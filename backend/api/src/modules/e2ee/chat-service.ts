import { createHmac, timingSafeEqual } from "node:crypto";
import {
  type Conversation,
  E2EE_LIMITS,
  type EncryptedEnvelope,
  type EncryptedGroupState,
  type EncryptedInbox,
  type EncryptedSent,
  Permission,
  type ReportReason,
} from "@realm/contracts";
import { and, asc, eq, inArray, isNotNull, isNull, schema, sql } from "@realm/db";
import { equalBytes, frankingCommitment } from "@realm/e2ee";
import { Limits } from "@realm/server-core";
import type { Deps } from "../../deps";
import { AppError, badRequest, conflict, notFound, rateLimited } from "../../lib/errors";
import type { ResolvedSession } from "../../lib/sessions";
import type { ConversationsService } from "../dms/service";
import { roomAccess } from "../spaces/access";
import type { E2eeService } from "./service";

const {
  channelRecipients,
  channels,
  devices,
  e2eeDeliveries,
  e2eeGroupDevices,
  e2eeGroups,
  e2eeMessages,
  reports,
} = schema;

const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64url"));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const INBOX_PAGE = 100;

const stale = () =>
  conflict("EPOCH_STALE", "This chat's keys changed. Catch up on new messages, then try again.");

/**
 * Encrypted chats, the server's part (docs/E2EE.md §7, §12, §17): it orders ciphertext, queues it
 * for each device, and signs the sender's franking commitment. It never has a key and never sees
 * text, who wrote a message isn't kept on its row, and rows are deleted once every device has
 * fetched them. Off unless REALM_E2EE_DMS is on (the prototype engine isn't audited yet).
 */
export class E2eeChatService {
  private readonly frankingSecret: Buffer;

  constructor(
    private readonly deps: Deps,
    private readonly e2ee: E2eeService,
    private readonly dms: ConversationsService,
  ) {
    // A key of its own, derived from the server secret, used for nothing else.
    this.frankingSecret = createHmac("sha256", deps.config.REALM_SECRET)
      .update("realm-franking-signature-v1")
      .digest();
  }

  private get db() {
    return this.deps.db;
  }

  /** On for everyone, or while it's being tried out, only for the accounts trying it. */
  private offered(userId: bigint) {
    const { REALM_E2EE_DMS: mode, REALM_E2EE_TESTERS: testers } = this.deps.config;
    if (mode === "on") return true;
    const id = userId.toString();
    return mode === "testers" && testers.split(",").some((t) => t.trim() === id);
  }

  private requireOn(auth: ResolvedSession) {
    if (!this.offered(auth.userId)) throw notFound("Encrypted chats");
  }

  private async enforce(rule: (typeof Limits)[keyof typeof Limits], key: string) {
    const r = await this.deps.limiter.hit(rule, key);
    if (!r.allowed) throw rateLimited(r.resetSeconds);
  }

  /**
   * The chat, if it's an encrypted one this person is in: an old separate encrypted chat, or a
   * one-to-one chat with encryption turned on. `wasOn` also lets in a chat where it was on once
   * and is off now (reporting a message sent while it was on).
   */
  private async chat(channelId: bigint, userId: bigint, wasOn = false) {
    const ctx = await roomAccess(this.db, channelId, userId);
    const { channel, recipients, permissions } = ctx;
    if (!recipients) throw notFound("Conversation");
    if (channel.encryption === "mls") return { channel, recipients, permissions };
    if (channel.type !== "dm" || recipients.length !== 2) throw notFound("Conversation");
    if (channel.e2eeOnBy === null && !(wasOn && channel.e2eeChangedAt)) {
      throw conflict("E2EE_OFF", "Encryption is off in this chat.");
    }
    return { channel, recipients, permissions };
  }

  private canSend(permissions: bigint) {
    if ((permissions & Permission.SEND_MESSAGES) === 0n) {
      throw new AppError(403, "BLOCKED", "You can't send messages in this conversation.");
    }
  }

  private async activeDevices(channelId: bigint, db: Pick<Deps["db"], "select"> = this.db) {
    return db
      .select({ deviceId: e2eeGroupDevices.deviceId, userId: e2eeGroupDevices.userId })
      .from(e2eeGroupDevices)
      .innerJoin(devices, eq(devices.id, e2eeGroupDevices.deviceId))
      .where(
        and(
          eq(e2eeGroupDevices.channelId, channelId),
          isNull(e2eeGroupDevices.removedEpoch),
          eq(devices.status, "approved"),
        ),
      );
  }

  /** The devices to deliver to, after checking the caller's device is in the group. */
  private async others(channelId: bigint, deviceId: bigint, recipients: bigint[]) {
    const all = await this.activeDevices(channelId);
    // A new phone: theirs isn't in the chat any more, or this one isn't in it yet. Sending now
    // would reach nobody, so the device is told to set the chat up again.
    const here = new Set(all.map((d) => d.userId));
    if (!all.some((d) => d.deviceId === deviceId) || recipients.some((r) => !here.has(r))) {
      throw conflict("GROUP_ENDED", "This chat needs setting up again. Try once more.");
    }
    return all.filter((d) => d.deviceId !== deviceId);
  }

  /**
   * This device was let into a newer group of this chat and hasn't fetched that yet: what it
   * would send now is locked with keys the others no longer have.
   */
  private async refuseBehind(tx: Pick<Deps["db"], "select">, channelId: bigint, deviceId: bigint) {
    const [waiting] = await tx
      .select({ id: e2eeMessages.id })
      .from(e2eeDeliveries)
      .innerJoin(e2eeMessages, eq(e2eeMessages.id, e2eeDeliveries.messageId))
      .where(
        and(
          eq(e2eeDeliveries.deviceId, deviceId),
          eq(e2eeMessages.channelId, channelId),
          eq(e2eeMessages.kind, "welcome"),
        ),
      )
      .limit(1);
    if (waiting) throw stale();
  }

  /** Tells people's live connections something is waiting. Says nothing about what. */
  private async nudge(channelId: bigint, userIds: bigint[]) {
    const data = { channelId: channelId.toString() };
    for (const id of new Set(userIds)) {
      await this.deps.bus.publish(`user:${id}`, { type: "E2EE_PENDING", data });
    }
  }

  private sign(channelId: bigint, submitterId: string, messageId: string, commitment: Uint8Array) {
    return createHmac("sha256", this.frankingSecret)
      .update(
        `REALM-FRANK-SIG-V1\nchannel:${channelId}\nsubmitter:${submitterId}\nmessage:${messageId}\n`,
      )
      .update(commitment)
      .digest();
  }

  /** Opens, or finds, the encrypted DM with someone. The same who-can-message rules as any DM. */
  async open(auth: ResolvedSession, recipientId: string): Promise<EncryptedGroupState> {
    this.requireOn(auth);
    await this.e2ee.approvedCaller(auth);
    await this.enforce(Limits.e2eeOpen, auth.userId.toString());
    // Before making the conversation, so a chat that can't start isn't left empty in the Inbox.
    const [ready] = await this.db
      .select({ id: devices.id })
      .from(devices)
      .where(and(eq(devices.userId, BigInt(recipientId)), eq(devices.status, "approved")))
      .limit(1);
    if (!ready) throw conflict("NOT_SET_UP", "They haven't set up encrypted chats yet.");
    const conversation = await this.dms.open(auth.userId, { recipientIds: [recipientId] }, "mls");
    return this.state(auth, BigInt(conversation.id));
  }

  /**
   * Turns encryption on or off in a one-to-one chat, for both people (0.1.8 and later). It stays
   * the same chat: a line in it says who changed it. Turning it on starts the chat's keys over,
   * so the phone that turned it on makes a fresh group. Old encrypted messages still waiting for
   * a phone are kept, so it can still fetch them.
   */
  async setEncryption(
    auth: ResolvedSession,
    channelId: bigint,
    on: boolean,
  ): Promise<Conversation> {
    // Turning it off is always allowed to the people in the chat, even after the test ends for
    // them (REALM_E2EE_DMS set to off, or taken off the testers list). Otherwise the chat would
    // stay locked with no way back to normal messages.
    if (on) this.requireOn(auth);
    await this.enforce(Limits.e2eeSwitch, auth.userId.toString());
    const ctx = await roomAccess(this.db, channelId, auth.userId);
    const { channel, recipients, permissions } = ctx;
    if (
      !recipients ||
      channel.type !== "dm" ||
      channel.encryption !== "none" ||
      recipients.length !== 2
    ) {
      throw notFound("Conversation");
    }
    const other = recipients.find((r) => r !== auth.userId);
    if (other === undefined) throw notFound("Conversation");
    this.canSend(permissions);
    // Already the way they asked: nothing changes, and no second line in the chat.
    if (on === (channel.e2eeOnBy !== null)) return this.dms.one(channelId, auth.userId);

    if (on) {
      // Both people need it: otherwise the other person couldn't read or answer the chat.
      if (!this.offered(other)) throw notFound("Encrypted chats");
      await this.e2ee.approvedCaller(auth);
      const [waiting] = await this.db
        .select({ userId: channelRecipients.userId })
        .from(channelRecipients)
        .where(
          and(eq(channelRecipients.channelId, channelId), isNotNull(channelRecipients.requestedAt)),
        )
        .limit(1);
      if (waiting) {
        throw conflict(
          "DM_REQUEST_PENDING",
          "You can turn on encryption once the message request is accepted.",
        );
      }
      const [ready] = await this.db
        .select({ id: devices.id })
        .from(devices)
        .where(and(eq(devices.userId, other), eq(devices.status, "approved")))
        .limit(1);
      if (!ready) {
        throw conflict(
          "NOT_SET_UP",
          "They need to open the newest Realm app on their phone first.",
        );
      }
    }

    const changedAt = new Date();
    const changed = await this.db.transaction(async (tx) => {
      // Only if nobody changed it in the meantime, so two taps can't write two lines.
      const done = await tx
        .update(channels)
        .set({ e2eeOnBy: on ? auth.userId : null, e2eeChangedAt: changedAt, updatedAt: changedAt })
        .where(
          and(
            eq(channels.id, channelId),
            on ? isNull(channels.e2eeOnBy) : isNotNull(channels.e2eeOnBy),
          ),
        )
        .returning({ id: channels.id });
      if (done.length === 0) return false;
      if (on) await this.clearGroup(tx, channelId);
      // Back in both lists if either had closed it, so the other person sees the change.
      await tx
        .update(channelRecipients)
        .set({ closedAt: null })
        .where(
          and(eq(channelRecipients.channelId, channelId), isNotNull(channelRecipients.closedAt)),
        );
      return true;
    });
    if (changed) {
      await this.dms.encryptionChanged(
        { ...channel, e2eeOnBy: on ? auth.userId : null, e2eeChangedAt: changedAt },
        auth.userId,
        recipients,
        on,
      );
    }
    return this.dms.one(channelId, auth.userId);
  }

  /**
   * Forgets a chat's old group: its devices, and welcomes and key changes nobody will need. The
   * encrypted messages still waiting for a phone stay until that phone fetches them.
   */
  private async clearGroup(tx: Pick<Deps["db"], "select" | "delete">, channelId: bigint) {
    await tx.delete(e2eeGroupDevices).where(eq(e2eeGroupDevices.channelId, channelId));
    await tx.delete(e2eeGroups).where(eq(e2eeGroups.channelId, channelId));
    const gone = await tx
      .select({ id: e2eeMessages.id })
      .from(e2eeMessages)
      .where(
        and(
          eq(e2eeMessages.channelId, channelId),
          inArray(e2eeMessages.kind, ["welcome", "commit"]),
        ),
      );
    if (gone.length > 0) {
      const ids = gone.map((g) => g.id);
      await tx.delete(e2eeDeliveries).where(inArray(e2eeDeliveries.messageId, ids));
      await tx.delete(e2eeMessages).where(inArray(e2eeMessages.id, ids));
    }
  }

  async state(auth: ResolvedSession, channelId: bigint): Promise<EncryptedGroupState> {
    this.requireOn(auth);
    await this.chat(channelId, auth.userId);
    const [group] = await this.db
      .select({ epoch: e2eeGroups.epoch })
      .from(e2eeGroups)
      .where(eq(e2eeGroups.channelId, channelId))
      .limit(1);
    const list = group ? await this.activeDevices(channelId) : [];
    return {
      channelId: channelId.toString(),
      epoch: group?.epoch ?? null,
      devices: list.map((d) => ({ userId: d.userId.toString(), deviceId: d.deviceId.toString() })),
    };
  }

  /**
   * The creator sets the group up: one welcome per device it added. First one in wins, unless it
   * replaces a group that someone's new phone can't get into. The people stay the same, and every
   * device checks for itself who is in the new one.
   */
  async init(
    auth: ResolvedSession,
    channelId: bigint,
    welcomes: { deviceId: string; welcome: string }[],
    replace = false,
  ): Promise<void> {
    this.requireOn(auth);
    const me = await this.e2ee.approvedCaller(auth);
    await this.enforce(Limits.e2eeCommit, me.id.toString());
    const { recipients, permissions } = await this.chat(channelId, auth.userId);
    this.canSend(permissions);

    const ids = welcomes.map((w) => BigInt(w.deviceId));
    if (new Set(ids).size !== ids.length || ids.includes(me.id)) {
      throw badRequest("BAD_REQUEST", "Each device gets one welcome, and not this device.");
    }
    const targets = await this.db
      .select({ id: devices.id, userId: devices.userId })
      .from(devices)
      .where(and(inArray(devices.id, ids), eq(devices.status, "approved")));
    if (targets.length !== ids.length || targets.some((d) => !recipients.includes(d.userId))) {
      throw badRequest("BAD_REQUEST", "A welcome is for a device that isn't in this chat.");
    }
    if (recipients.some((r) => r !== auth.userId && !targets.some((d) => d.userId === r))) {
      throw badRequest("BAD_REQUEST", "Everyone in the chat needs at least one device in it.");
    }

    await this.db.transaction(async (tx) => {
      const made = await tx
        .insert(e2eeGroups)
        .values({ channelId, epoch: 1 })
        .onConflictDoNothing()
        .returning({ channelId: e2eeGroups.channelId });
      if (made.length === 0) {
        if (!replace) throw conflict("CONFLICT", "This chat is already set up.");
        await tx
          .select({ epoch: e2eeGroups.epoch })
          .from(e2eeGroups)
          .where(eq(e2eeGroups.channelId, channelId))
          .for("update");
        await tx.delete(e2eeGroupDevices).where(eq(e2eeGroupDevices.channelId, channelId));
        await tx
          .update(e2eeGroups)
          .set({ epoch: 1, updatedAt: new Date() })
          .where(eq(e2eeGroups.channelId, channelId));
        // Welcomes to the group this one replaces would only lead nowhere.
        const gone = await tx
          .select({ id: e2eeMessages.id })
          .from(e2eeMessages)
          .where(and(eq(e2eeMessages.channelId, channelId), eq(e2eeMessages.kind, "welcome")));
        if (gone.length > 0) {
          const ids = gone.map((g) => g.id);
          await tx.delete(e2eeDeliveries).where(inArray(e2eeDeliveries.messageId, ids));
          await tx.delete(e2eeMessages).where(inArray(e2eeMessages.id, ids));
        }
      }
      await tx
        .insert(e2eeGroupDevices)
        .values([
          { channelId, deviceId: me.id, userId: auth.userId, addedEpoch: 1 },
          ...targets.map((d) => ({ channelId, deviceId: d.id, userId: d.userId, addedEpoch: 1 })),
        ]);
      for (const w of welcomes) {
        const id = this.deps.ids.next();
        await tx
          .insert(e2eeMessages)
          .values({ id, channelId, epoch: 1, kind: "welcome", ciphertext: bytes(w.welcome) });
        await tx.insert(e2eeDeliveries).values({ messageId: id, deviceId: BigInt(w.deviceId) });
      }
    });
    await this.nudge(
      channelId,
      targets.map((d) => d.userId),
    );
  }

  async send(
    auth: ResolvedSession,
    channelId: bigint,
    body: { epoch: number; ciphertext: string; frankingCommitment: string },
  ): Promise<EncryptedSent> {
    this.requireOn(auth);
    const me = await this.e2ee.approvedCaller(auth);
    await this.enforce(Limits.e2eeSend, me.id.toString());
    const { channel, permissions, recipients } = await this.chat(channelId, auth.userId);
    this.canSend(permissions);
    const to = await this.others(channelId, me.id, recipients);

    const id = this.deps.ids.next();
    const commitment = bytes(body.frankingCommitment);
    const signature = this.sign(channelId, auth.userId.toString(), id.toString(), commitment);
    const createdAt = new Date();
    await this.db.transaction(async (tx) => {
      // Someone may have just turned encryption off. Checked under a lock, so the switch waits.
      // (The chat is locked before its group, the same order the switch uses.)
      if (channel.encryption !== "mls") {
        const [now] = await tx
          .select({ by: channels.e2eeOnBy })
          .from(channels)
          .where(eq(channels.id, channelId))
          .for("update");
        if (!now?.by) throw conflict("E2EE_OFF", "Encryption is off in this chat.");
      }
      // Locked so a key change can't slip in between the check and the insert.
      const [group] = await tx
        .select({ epoch: e2eeGroups.epoch })
        .from(e2eeGroups)
        .where(eq(e2eeGroups.channelId, channelId))
        .for("update");
      await this.refuseBehind(tx, channelId, me.id);
      if (!group || group.epoch !== body.epoch) throw stale();
      await tx.insert(e2eeMessages).values({
        id,
        channelId,
        epoch: body.epoch,
        kind: "application",
        ciphertext: bytes(body.ciphertext),
        frankingCommitment: commitment,
        serverSignature: signature,
        createdAt,
      });
      if (to.length > 0) {
        await tx
          .insert(e2eeDeliveries)
          .values(to.map((d) => ({ messageId: id, deviceId: d.deviceId })));
      }
      await tx.update(channels).set({ updatedAt: createdAt }).where(eq(channels.id, channelId));
      // A conversation someone closed comes back to their list when something new is said.
      await tx
        .update(channelRecipients)
        .set({ closedAt: null })
        .where(
          and(eq(channelRecipients.channelId, channelId), isNotNull(channelRecipients.closedAt)),
        );
    });
    await this.nudge(
      channelId,
      to.map((d) => d.userId),
    );
    return {
      id: id.toString(),
      serverSignature: b64(signature),
      createdAt: createdAt.toISOString(),
    };
  }

  /** A key change. Only the first one made in an epoch is accepted; the rest catch up and retry. */
  async commit(
    auth: ResolvedSession,
    channelId: bigint,
    body: { epoch: number; commit: string },
  ): Promise<EncryptedSent> {
    this.requireOn(auth);
    const me = await this.e2ee.approvedCaller(auth);
    await this.enforce(Limits.e2eeCommit, me.id.toString());
    const { recipients } = await this.chat(channelId, auth.userId);
    const to = await this.others(channelId, me.id, recipients);

    const id = this.deps.ids.next();
    const createdAt = new Date();
    await this.db.transaction(async (tx) => {
      await this.refuseBehind(tx, channelId, me.id);
      const moved = await tx
        .update(e2eeGroups)
        .set({ epoch: sql`${e2eeGroups.epoch} + 1`, updatedAt: createdAt })
        .where(and(eq(e2eeGroups.channelId, channelId), eq(e2eeGroups.epoch, body.epoch)))
        .returning({ epoch: e2eeGroups.epoch });
      if (moved.length === 0) throw stale();
      await tx.insert(e2eeMessages).values({
        id,
        channelId,
        epoch: body.epoch,
        kind: "commit",
        ciphertext: bytes(body.commit),
        createdAt,
      });
      if (to.length > 0) {
        await tx
          .insert(e2eeDeliveries)
          .values(to.map((d) => ({ messageId: id, deviceId: d.deviceId })));
      }
    });
    await this.nudge(
      channelId,
      to.map((d) => d.userId),
    );
    return { id: id.toString(), serverSignature: null, createdAt: createdAt.toISOString() };
  }

  /** What's waiting for this device, oldest first. */
  async inbox(auth: ResolvedSession): Promise<EncryptedInbox> {
    this.requireOn(auth);
    const me = await this.e2ee.approvedCaller(auth);
    const rows = await this.db
      .select({ m: e2eeMessages })
      .from(e2eeDeliveries)
      .innerJoin(e2eeMessages, eq(e2eeMessages.id, e2eeDeliveries.messageId))
      .where(eq(e2eeDeliveries.deviceId, me.id))
      .orderBy(asc(e2eeDeliveries.messageId))
      .limit(INBOX_PAGE + 1);
    const messages: EncryptedEnvelope[] = rows.slice(0, INBOX_PAGE).map(({ m }) => ({
      id: m.id.toString(),
      channelId: m.channelId.toString(),
      kind: m.kind,
      epoch: m.epoch,
      ciphertext: b64(m.ciphertext),
      frankingCommitment: m.frankingCommitment ? b64(m.frankingCommitment) : null,
      serverSignature: m.serverSignature ? b64(m.serverSignature) : null,
      createdAt: m.createdAt.toISOString(),
    }));
    return { messages, more: rows.length > INBOX_PAGE };
  }

  /** This device has them now. Ciphertext nobody is waiting for any more is deleted. */
  async ack(auth: ResolvedSession, ids: string[]): Promise<void> {
    this.requireOn(auth);
    const me = await this.e2ee.approvedCaller(auth);
    const list = ids.map(BigInt);
    await this.db.transaction(async (tx) => {
      const done = await tx
        .delete(e2eeDeliveries)
        .where(and(eq(e2eeDeliveries.deviceId, me.id), inArray(e2eeDeliveries.messageId, list)))
        .returning({ id: e2eeDeliveries.messageId });
      if (done.length === 0) return;
      await tx.delete(e2eeMessages).where(
        and(
          inArray(
            e2eeMessages.id,
            done.map((d) => d.id),
          ),
          sql`not exists (select 1 from e2ee_deliveries d where d.message_id = ${e2eeMessages.id})`,
        ),
      );
    });
  }

  /**
   * A proven report (§17). The reporter reveals one message and its franking key. The server's
   * own signature shows that sender submitted that commitment here, and the commitment shows it
   * was for exactly this text. Nothing else in the chat is revealed.
   */
  async report(
    auth: ResolvedSession,
    channelId: bigint,
    body: {
      messageId: string;
      senderUserId: string;
      payload: string;
      frankingKey: string;
      frankingCommitment: string;
      serverSignature: string;
      reason: ReportReason;
      details?: string;
    },
  ): Promise<void> {
    this.requireOn(auth);
    await this.enforce(Limits.e2eeReport, auth.userId.toString());
    const { recipients } = await this.chat(channelId, auth.userId, true);
    const sender = BigInt(body.senderUserId);
    if (sender === auth.userId || !recipients.includes(sender)) {
      throw badRequest("BAD_REQUEST", "Report a message someone else sent in this chat.");
    }
    const commitment = bytes(body.frankingCommitment);
    const payload = bytes(body.payload);
    const expected = this.sign(channelId, body.senderUserId, body.messageId, commitment);
    const given = Buffer.from(body.serverSignature, "base64url");
    const proven =
      given.length === expected.length &&
      timingSafeEqual(given, expected) &&
      equalBytes(
        frankingCommitment(
          bytes(body.frankingKey),
          payload,
          channelId.toString(),
          body.senderUserId,
        ),
        commitment,
      );
    if (!proven) {
      throw badRequest("SIGNATURE_INVALID", "That message couldn't be proven, so it wasn't sent.");
    }
    await this.db
      .insert(reports)
      .values({
        id: this.deps.ids.next(),
        reporterId: auth.userId,
        targetType: "message",
        targetId: BigInt(body.messageId),
        communityId: null,
        reason: body.reason,
        details: body.details || null,
        evidence: {
          encrypted: true,
          verified: true,
          channelId: channelId.toString(),
          authorId: body.senderUserId,
          // The message as the reporter's device decrypted it (Realm's message JSON).
          content: Buffer.from(payload).toString("utf8").slice(0, E2EE_LIMITS.reportTextChars),
        },
      })
      .onConflictDoNothing();
  }
}
