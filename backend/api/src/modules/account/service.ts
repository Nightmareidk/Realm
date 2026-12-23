import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import {
  type BackupCodes,
  type ConfirmWithPassword,
  DELETION_GRACE_DAYS,
  type DeletionScheduled,
  type TwoStepSetup,
  type TwoStepStatus,
} from "@realm/contracts";
import { and, eq, inArray, isNull, lt, ne, or, schema, sql } from "@realm/db";
import {
  hashPassword,
  hmacHex,
  Limits,
  newTotpSecret,
  randomNumericCode,
  randomToken,
  safeEqual,
  seal,
  totpUri,
  unseal,
  verifyPassword,
  verifyTotp,
} from "@realm/server-core";
import type { Deps } from "../../deps";
import { AppError, badRequest, rateLimited } from "../../lib/errors";
import { alive } from "../../lib/message-alive";
import { type ClientContext, revokeAllSessions } from "../../lib/sessions";
import { confirmCodeEmail, deletionScheduledEmail, twoStepChangedEmail } from "../auth/emails";

const CONFIRM_CODE_SECONDS = 10 * 60;
/** Few wrong tries per code, since 4 digits are quick to guess. */
const CONFIRM_CODE_TRIES = 3;
const wrongConfirmCode = () =>
  new AppError(401, "INVALID_CODE", "That code isn't right or has expired. Ask for a new one.");

const {
  accountIdentityKeys,
  devices,
  keyPackages,
  users,
  userSettings,
  securityEvents,
  mfaBackupCodes,
  posts,
  comments,
  stories,
  notes,
  feedback,
  follows,
  relationships,
  closeFriends,
  accountMutes,
  saves,
  collections,
  collectionItems,
  postTags,
  communities,
  communityMembers,
  memberRoles,
  pushTokens,
  sessions,
  soundLikes,
  playlists,
  playlistItems,
  messages,
  messageAttachments,
  media,
} = schema;

type UserRow = typeof users.$inferSelect;
const BACKUP_CODE_COUNT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

/** xxxx-xxxx from an alphabet without look-alikes (no 0/o, 1/l/i). */
function backupCode(): string {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(8);
  const chars = [...bytes].map((b) => abc[b % abc.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/**
 * Your account: two-step sign-in, taking a break, deleting it (30 days to change your mind, as
 * Instagram does), and a copy of everything Realm keeps about you.
 */
export class AccountService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  private hashBackup(code: string) {
    return hmacHex(this.deps.config.REALM_SECRET, `backup:${code.toLowerCase()}`);
  }

  private async log(
    userId: bigint,
    type: (typeof securityEvents.$inferInsert)["type"],
    ip: string,
  ) {
    await this.db.insert(securityEvents).values({ id: this.deps.ids.next(), userId, type, ip });
  }

  private mail(m: Parameters<Deps["mailer"]["send"]>[0]) {
    this.deps.mailer.send(m).catch((err) => this.deps.logger.error({ err }, "mail send failed"));
  }

  async user(userId: bigint): Promise<UserRow> {
    const [u] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!u) throw new AppError(401, "UNAUTHORIZED", "Sign in to continue");
    return u;
  }

  /**
   * The second step: a code from the app (each one works once), or a backup code (used up).
   * Returns false for a wrong code; never says which kind was wrong.
   */
  async checkSecondStep(user: UserRow, code: string, ip: string): Promise<boolean> {
    if (!user.mfaSecret) return true;
    const clean = code.replace(/\s+/g, "").toLowerCase();
    if (/^\d{6}$/.test(clean)) {
      const step = verifyTotp(unseal(this.deps.config.REALM_SECRET, user.mfaSecret), clean);
      if (step === null || (user.mfaLastStep !== null && step <= user.mfaLastStep)) return false;
      // Only one request can claim this step: the update is the lock.
      const claimed = await this.db
        .update(users)
        .set({ mfaLastStep: step })
        .where(
          and(eq(users.id, user.id), or(isNull(users.mfaLastStep), lt(users.mfaLastStep, step))),
        )
        .returning({ id: users.id });
      return claimed.length === 1;
    }
    const used = await this.db
      .update(mfaBackupCodes)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(mfaBackupCodes.userId, user.id),
          eq(mfaBackupCodes.codeHash, this.hashBackup(clean)),
          isNull(mfaBackupCodes.usedAt),
        ),
      )
      .returning({ userId: mfaBackupCodes.userId });
    if (used.length === 0) return false;
    await this.log(user.id, "mfa_backup_used", ip);
    return true;
  }

  private confirmKey(userId: bigint) {
    return `confirm-code:${userId}`;
  }

  private confirmHash(code: string) {
    return hmacHex(this.deps.config.REALM_SECRET, `confirm:${code.trim()}`);
  }

  /**
   * Emails a 4-digit code that confirms a step that can't be undone (deleting the account, taking
   * a break, turning off two-step sign-in, new backup codes, encrypted-chat changes). Only the
   * code's HMAC is kept; a new code replaces the old one.
   */
  async sendConfirmCode(userId: bigint) {
    const r = await this.deps.limiter.hit(Limits.confirmCode, userId.toString());
    if (!r.allowed) throw rateLimited(r.resetSeconds);
    const u = await this.user(userId);
    const code = randomNumericCode(4);
    await this.deps.kv.set(
      this.confirmKey(userId),
      JSON.stringify({ h: this.confirmHash(code), n: 0 }),
      CONFIRM_CODE_SECONDS,
    );
    this.mail(confirmCodeEmail({ to: u.email, code, minutes: CONFIRM_CODE_SECONDS / 60 }));
    // In development only, like the sign-in code: the last code, readable from a file.
    const file = this.deps.config.REALM_LOGIN_CODE_FILE;
    if (file && !this.deps.config.isProduction) {
      await writeFile(file, `${code}\n`).catch((err) =>
        this.deps.logger.error({ err }, "confirm code file write failed"),
      );
    }
  }

  /** The emailed confirm code: a few tries, then it's gone. Not used up yet when it's right. */
  private async checkConfirmCode(userId: bigint, code: string) {
    const key = this.confirmKey(userId);
    const saved = await this.deps.kv.get(key);
    const pending = saved ? (JSON.parse(saved) as { h: string; n: number }) : null;
    if (pending && safeEqual(pending.h, this.confirmHash(code))) return;
    if (pending) {
      if (pending.n + 1 >= CONFIRM_CODE_TRIES) await this.deps.kv.del(key);
      else {
        await this.deps.kv.set(
          key,
          JSON.stringify({ h: pending.h, n: pending.n + 1 }),
          CONFIRM_CODE_SECONDS,
        );
      }
    }
    throw wrongConfirmCode();
  }

  /**
   * The password or the emailed code, then the app's code if two-step is on. Limited, so it can't
   * be used to guess any of them. The emailed code works once: it's used up when all is right.
   */
  async confirm(user: UserRow, body: ConfirmWithPassword, client: ClientContext) {
    const r = await this.deps.limiter.hit(Limits.accountConfirm, user.id.toString());
    if (!r.allowed) throw rateLimited(r.resetSeconds);
    if (body.emailCode !== undefined) {
      await this.checkConfirmCode(user.id, body.emailCode);
    } else if (body.password === undefined) {
      throw badRequest("VALIDATION_FAILED", "Enter the code we emailed you.");
    } else if (!(await verifyPassword(user.passwordHash, body.password))) {
      throw new AppError(401, "INVALID_CREDENTIALS", "That password isn't right.");
    }
    if (user.mfaSecret) {
      if (!body.code) {
        throw new AppError(401, "MFA_REQUIRED", "Enter the code from your authenticator app.");
      }
      if (!(await this.checkSecondStep(user, body.code, client.ip))) {
        throw new AppError(401, "INVALID_CODE", "That code isn't right. Try the newest one.");
      }
    }
    // Taking it is the lock: two requests with the same code can't both pass.
    if (body.emailCode !== undefined && !(await this.deps.kv.take(this.confirmKey(user.id)))) {
      throw wrongConfirmCode();
    }
  }

  async twoStepStatus(userId: bigint): Promise<TwoStepStatus> {
    const u = await this.user(userId);
    const [left] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(mfaBackupCodes)
      .where(and(eq(mfaBackupCodes.userId, userId), isNull(mfaBackupCodes.usedAt)));
    return { enabled: u.mfaSecret !== null, backupCodesLeft: u.mfaSecret ? (left?.n ?? 0) : 0 };
  }

  /** A new secret to show as a QR code. Nothing is saved until a code from it is confirmed. */
  async setupTwoStep(userId: bigint): Promise<TwoStepSetup> {
    const u = await this.user(userId);
    if (u.mfaSecret) throw badRequest("BAD_REQUEST", "Two-step sign-in is already on.");
    const secret = newTotpSecret();
    return { secret, uri: totpUri(secret, `@${u.username}`) };
  }

  async enableTwoStep(
    userId: bigint,
    secret: string,
    code: string,
    client: ClientContext,
  ): Promise<BackupCodes> {
    const r = await this.deps.limiter.hit(Limits.accountConfirm, userId.toString());
    if (!r.allowed) throw rateLimited(r.resetSeconds);
    const u = await this.user(userId);
    if (u.mfaSecret) throw badRequest("BAD_REQUEST", "Two-step sign-in is already on.");
    // The review account is shared (the Demo button): one visitor must not lock the others out.
    const review = (this.deps.config.AIASD_REVIEW_EMAIL ?? "").trim().toLowerCase();
    if (review && u.email.toLowerCase() === review) {
      throw new AppError(403, "FORBIDDEN", "The demo account can't use two-step sign-in.");
    }
    const step = verifyTotp(secret, code);
    if (step === null) {
      throw new AppError(
        401,
        "INVALID_CODE",
        "That code didn't match. Check the phone's time is set automatically, then try the newest code.",
      );
    }
    const codes = await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({
          mfaSecret: seal(this.deps.config.REALM_SECRET, secret),
          mfaEnabledAt: new Date(),
          mfaLastStep: step,
        })
        .where(and(eq(users.id, userId), isNull(users.mfaSecret)));
      return this.replaceBackupCodes(tx, userId);
    });
    await this.log(userId, "mfa_enabled", client.ip);
    this.mail(twoStepChangedEmail({ to: u.email, on: true }));
    return { codes };
  }

  private async replaceBackupCodes(tx: Pick<Deps["db"], "delete" | "insert">, userId: bigint) {
    const codes = Array.from({ length: BACKUP_CODE_COUNT }, backupCode);
    await tx.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
    await tx
      .insert(mfaBackupCodes)
      .values(codes.map((c) => ({ userId, codeHash: this.hashBackup(c) })));
    return codes;
  }

  async newBackupCodes(userId: bigint, body: ConfirmWithPassword, client: ClientContext) {
    const u = await this.user(userId);
    if (!u.mfaSecret) throw badRequest("BAD_REQUEST", "Turn on two-step sign-in first.");
    await this.confirm(u, body, client);
    return { codes: await this.db.transaction((tx) => this.replaceBackupCodes(tx, userId)) };
  }

  async disableTwoStep(userId: bigint, body: ConfirmWithPassword, client: ClientContext) {
    const u = await this.user(userId);
    if (!u.mfaSecret) return;
    await this.confirm(u, body, client);
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ mfaSecret: null, mfaEnabledAt: null, mfaLastStep: null })
        .where(eq(users.id, userId));
      await tx.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
    });
    await this.log(userId, "mfa_disabled", client.ip);
    this.mail(twoStepChangedEmail({ to: u.email, on: false }));
  }

  /** Spaces you own need a new owner first, or they'd be left with nobody in charge. */
  private async refuseIfOwner(userId: bigint) {
    const owned = await this.db
      .select({ name: communities.name })
      .from(communities)
      .where(and(eq(communities.ownerId, userId), isNull(communities.deletedAt)))
      .limit(3);
    if (owned.length > 0) {
      throw new AppError(
        409,
        "OWNER_CANNOT_LEAVE",
        `You own ${owned.map((s) => s.name).join(", ")}. Give each Space to someone else, or delete it, first.`,
      );
    }
  }

  /** Taking a break: hidden from everyone until you sign in again. Nothing is deleted. */
  async deactivate(userId: bigint, body: ConfirmWithPassword, client: ClientContext) {
    const u = await this.user(userId);
    await this.confirm(u, body, client);
    await this.db
      .update(users)
      .set({ status: "deactivated", deletionScheduledAt: null })
      .where(and(eq(users.id, userId), eq(users.status, "active")));
    await revokeAllSessions(this.deps, this.db, userId);
    await this.log(userId, "deactivated", client.ip);
  }

  /** Hidden now; deleted for good after 30 days unless they sign in first. */
  async requestDeletion(
    userId: bigint,
    body: ConfirmWithPassword,
    client: ClientContext,
  ): Promise<DeletionScheduled> {
    const u = await this.user(userId);
    await this.confirm(u, body, client);
    await this.refuseIfOwner(userId);
    const when = new Date(Date.now() + DELETION_GRACE_DAYS * DAY_MS);
    await this.db
      .update(users)
      .set({ status: "deactivated", deletionScheduledAt: when })
      .where(eq(users.id, userId));
    await revokeAllSessions(this.deps, this.db, userId);
    await this.log(userId, "deletion_requested", client.ip);
    this.mail(deletionScheduledEmail({ to: u.email, when }));
    return { deletesAt: when.toISOString() };
  }

  /**
   * Signing in during a break or the 30 days brings everything back. Returns what was undone.
   */
  async welcomeBack(user: UserRow, ip: string): Promise<"deactivated" | "deletion_cancelled"> {
    const kind = user.deletionScheduledAt ? "deletion_cancelled" : "deactivated";
    await this.db
      .update(users)
      .set({ status: "active", deletionScheduledAt: null })
      .where(and(eq(users.id, user.id), eq(users.status, "deactivated")));
    await this.log(user.id, "reactivated", ip);
    return kind;
  }

  /**
   * Accounts whose 30 days are up: everything they made goes, and the account becomes an empty
   * "Deleted account" (messages they sent in group chats stay, under that name, as on Discord).
   * Safe to run on several servers at once: each account is claimed by one update.
   */
  async sweepDeletions(now = new Date(), only?: readonly bigint[]) {
    const due = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          inArray(users.status, ["deactivated", "suspended"]),
          lt(users.deletionScheduledAt, now),
          // Just these accounts (the course's demo people), not everyone who is due.
          only ? inArray(users.id, [...only]) : undefined,
        ),
      )
      .limit(50);
    for (const { id } of due) {
      try {
        await this.erase(id, now);
      } catch (err) {
        this.deps.logger.error({ err, userId: id.toString() }, "account deletion failed");
      }
    }
    return due.length;
  }

  private async erase(userId: bigint, at: Date) {
    const placeholder = await hashPassword(randomToken());
    await this.db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(users)
        .set({
          status: "deleted",
          deletedAt: new Date(),
          deletionScheduledAt: null,
          bannedUntil: null,
          username: `deleted_${userId}`,
          displayName: "Deleted account",
          email: `deleted+${userId}@deleted.invalid`,
          emailVerifiedAt: null,
          // The column can't be empty; this placeholder replaces the real birthday.
          birthDate: "1900-01-01",
          passwordHash: placeholder,
          bio: null,
          pronouns: null,
          websiteUrl: null,
          category: null,
          avatarMediaId: null,
          bannerMediaId: null,
          accentColor: null,
          verified: null,
          verifiedAt: null,
          staffRole: null,
          mfaSecret: null,
          mfaEnabledAt: null,
          mfaLastStep: null,
        })
        .where(
          and(
            eq(users.id, userId),
            inArray(users.status, ["deactivated", "suspended"]),
            // Still due: not signed back in to, or let back in by staff, a moment ago.
            lt(users.deletionScheduledAt, at),
          ),
        )
        .returning({ id: users.id });
      if (!claimed) return;
      const now = new Date();
      // Spaces a wiped account still owned: the longest-standing member takes over, or it closes.
      const owned = await tx
        .select({ id: communities.id })
        .from(communities)
        .where(and(eq(communities.ownerId, userId), isNull(communities.deletedAt)));
      for (const space of owned) {
        const [heir] = await tx
          .select({ id: communityMembers.userId })
          .from(communityMembers)
          .innerJoin(users, eq(users.id, communityMembers.userId))
          .where(
            and(
              eq(communityMembers.communityId, space.id),
              ne(communityMembers.userId, userId),
              eq(users.status, "active"),
            ),
          )
          .orderBy(communityMembers.joinedAt)
          .limit(1);
        await tx
          .update(communities)
          .set(heir ? { ownerId: heir.id } : { deletedAt: now })
          .where(eq(communities.id, space.id));
      }
      await tx
        .update(posts)
        .set({ deletedAt: now })
        .where(and(eq(posts.authorId, userId), isNull(posts.deletedAt)));
      // Their words go too, including posts they had already deleted.
      await tx.update(posts).set({ body: null }).where(eq(posts.authorId, userId));
      await tx
        .update(comments)
        .set({ deletedAt: now, body: "" })
        .where(eq(comments.authorId, userId));
      await tx
        .update(stories)
        .set({ deletedAt: now })
        .where(and(eq(stories.authorId, userId), isNull(stories.deletedAt)));
      await tx.delete(notes).where(eq(notes.userId, userId));
      // Child safety concerns stay, like reports do; everything else they wrote to Realm goes.
      await tx
        .delete(feedback)
        .where(and(eq(feedback.userId, userId), ne(feedback.kind, "child_safety")));
      // Encrypted chats: nobody can add their devices any more, and their key is retired.
      await tx
        .delete(keyPackages)
        .where(sql`${keyPackages.deviceId} in (select id from devices where user_id = ${userId})`);
      await tx
        .update(devices)
        .set({ status: "revoked", revokedAt: now })
        .where(and(eq(devices.userId, userId), ne(devices.status, "revoked")));
      await tx
        .update(accountIdentityKeys)
        .set({ supersededAt: now })
        .where(
          and(eq(accountIdentityKeys.userId, userId), isNull(accountIdentityKeys.supersededAt)),
        );
      await tx
        .delete(follows)
        .where(or(eq(follows.followerId, userId), eq(follows.followeeId, userId)));
      await tx
        .delete(relationships)
        .where(or(eq(relationships.userId, userId), eq(relationships.targetId, userId)));
      await tx
        .delete(closeFriends)
        .where(or(eq(closeFriends.userId, userId), eq(closeFriends.friendId, userId)));
      await tx
        .delete(accountMutes)
        .where(or(eq(accountMutes.userId, userId), eq(accountMutes.targetId, userId)));
      await tx.delete(postTags).where(eq(postTags.userId, userId));
      await tx.delete(saves).where(eq(saves.userId, userId));
      const mine = tx
        .select({ id: collections.id })
        .from(collections)
        .where(eq(collections.userId, userId));
      await tx.delete(collectionItems).where(inArray(collectionItems.collectionId, mine));
      await tx.delete(collections).where(eq(collections.userId, userId));
      await tx.delete(soundLikes).where(eq(soundLikes.userId, userId));
      const lists = tx
        .select({ id: playlists.id })
        .from(playlists)
        .where(eq(playlists.ownerId, userId));
      await tx.delete(playlistItems).where(inArray(playlistItems.playlistId, lists));
      await tx.delete(playlists).where(eq(playlists.ownerId, userId));
      await tx.delete(memberRoles).where(eq(memberRoles.userId, userId));
      await tx.delete(communityMembers).where(eq(communityMembers.userId, userId));
      await tx.delete(pushTokens).where(eq(pushTokens.userId, userId));
      await tx.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
      await tx.delete(userSettings).where(eq(userSettings.userId, userId));
      await tx
        .update(sessions)
        .set({ revokedAt: now, ipCreated: null, userAgent: null, country: null })
        .where(eq(sessions.userId, userId));
      await tx.update(securityEvents).set({ ip: null }).where(eq(securityEvents.userId, userId));
    });
    await this.eraseUploads(userId);
  }

  /**
   * The files they uploaded (photos, videos, voice notes, files), except ones still attached to a
   * message in a group chat, which stays like the message itself. A file that fails to delete
   * is logged for a person to look at; the account itself is already erased.
   */
  private async eraseUploads(userId: bigint) {
    const theirs = await this.db
      .select({ id: media.id, key: media.storageKey, variants: media.variants })
      .from(media)
      .where(
        and(
          eq(media.ownerId, userId),
          ne(media.status, "failed"),
          sql`not exists (select 1 from ${messageAttachments} inner join ${messages} on ${messages.id} = ${messageAttachments.messageId} where ${messageAttachments.mediaId} = ${media.id} and ${messages.deletedAt} is null)`,
        ),
      );
    for (const file of theirs) {
      const keys = [file.key, ...Object.values(file.variants ?? {}).map((v) => v.key)];
      try {
        for (const key of new Set(keys)) await this.deps.storage.delete(key);
        await this.db.update(media).set({ status: "failed" }).where(eq(media.id, file.id));
      } catch (err) {
        this.deps.logger.error(
          { err, userId: userId.toString(), mediaId: file.id.toString() },
          "deleting an upload of a deleted account failed",
        );
      }
    }
  }

  /**
   * A copy of everything Realm keeps about you, as one JSON file: profile, settings, posts,
   * comments, Stories, who you follow and who follows you, saves, collections, your messages.
   */
  async exportData(userId: bigint) {
    const r = await this.deps.limiter.hit(Limits.dataExport, userId.toString());
    if (!r.allowed) throw rateLimited(r.resetSeconds);
    const u = await this.user(userId);
    const [settings] = await this.db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId));
    const name = (rows: { id: bigint; username: string }[]) => rows.map((x) => `@${x.username}`);
    const following = await this.db
      .select({ id: users.id, username: users.username })
      .from(follows)
      .innerJoin(users, eq(users.id, follows.followeeId))
      .where(eq(follows.followerId, userId));
    const followers = await this.db
      .select({ id: users.id, username: users.username })
      .from(follows)
      .innerJoin(users, eq(users.id, follows.followerId))
      .where(eq(follows.followeeId, userId));
    const myPosts = await this.db
      .select({
        id: posts.id,
        kind: posts.kind,
        caption: posts.body,
        createdAt: posts.createdAt,
        archived: posts.archivedAt,
      })
      .from(posts)
      .where(and(eq(posts.authorId, userId), isNull(posts.deletedAt)));
    const myComments = await this.db
      .select({ postId: comments.postId, text: comments.body, createdAt: comments.createdAt })
      .from(comments)
      .where(and(eq(comments.authorId, userId), isNull(comments.deletedAt)));
    const myStories = await this.db
      .select({ id: stories.id, caption: stories.caption, createdAt: stories.createdAt })
      .from(stories)
      .where(and(eq(stories.authorId, userId), isNull(stories.deletedAt)));
    const mySaves = await this.db
      .select({ postId: saves.postId, savedAt: saves.createdAt })
      .from(saves)
      .where(eq(saves.userId, userId));
    const myCollections = await this.db
      .select({ id: collections.id, name: collections.name })
      .from(collections)
      .where(eq(collections.userId, userId));
    const myMessages = await this.db
      .select({
        roomId: messages.channelId,
        text: messages.content,
        sentAt: messages.createdAt,
      })
      .from(messages)
      .where(and(eq(messages.authorId, userId), alive()))
      .limit(50_000);
    const myFeedback = await this.db
      .select({ about: feedback.kind, text: feedback.message, sentAt: feedback.createdAt })
      .from(feedback)
      .where(eq(feedback.userId, userId));
    const str = (v: unknown): unknown =>
      typeof v === "bigint"
        ? v.toString()
        : v instanceof Date
          ? v.toISOString()
          : Array.isArray(v)
            ? v.map(str)
            : v && typeof v === "object"
              ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, str(x)]))
              : v;
    return str({
      exportedAt: new Date(),
      account: {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        email: u.email,
        birthDate: u.birthDate,
        bio: u.bio,
        pronouns: u.pronouns,
        website: u.websiteUrl,
        accountKind: u.accountKind,
        createdAt: u.createdAt,
        twoStepOn: u.mfaSecret !== null,
      },
      settings: settings ? { ...settings, userId: undefined } : null,
      following: name(following),
      followers: name(followers),
      posts: myPosts,
      comments: myComments,
      stories: myStories,
      saved: mySaves,
      collections: myCollections,
      messages: myMessages,
      feedback: myFeedback,
    }) as Record<string, unknown>;
  }
}
