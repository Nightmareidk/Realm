import {
  type AccountAction,
  type AccountBanBody,
  type AdminAppeal,
  BAN_RULES,
  type BanNotice,
  type BanRule,
  DELETION_GRACE_DAYS,
  type MyWarning,
  type WarnBody,
} from "@realm/contracts";
import { and, desc, eq, inArray, isNotNull, isNull, lt, schema, sql } from "@realm/db";
import { randomToken, sha256Hex } from "@realm/server-core";
import type { Deps } from "../../deps";
import { AppError, badRequest } from "../../lib/errors";
import { summaryColumns, toUserSummary } from "../../lib/serialize-spaces";
import { revokeAllSessions } from "../../lib/sessions";
import { appealRejectedEmail, banEmail, unbanEmail, warningEmail, wipeEmail } from "./emails";

const { users, accountActions } = schema;
type UserRow = typeof users.$inferSelect;
type ActionRow = typeof accountActions.$inferSelect;

const DAY_MS = 24 * 60 * 60 * 1000;
const APPEAL_TTL_SECONDS = 60 * 60;

export const ruleLabel = (rule: string | null) =>
  BAN_RULES[(rule ?? "other") as BanRule] ?? BAN_RULES.other;

/**
 * Warnings, bans, wipes and appeals. A ban hides the account and signs it out, and deletes
 * nothing. A wipe is a ban that ends in deletion after 30 days, and can be stopped until then.
 * Who may do what is decided by AdminService; this only does it, and remembers it.
 */
export class BanService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  private mail(m: Parameters<Deps["mailer"]["send"]>[0]) {
    this.deps.mailer.send(m).catch((err) => this.deps.logger.error({ err }, "mail send failed"));
  }

  private record(
    userId: bigint,
    actorId: bigint | null,
    kind: ActionRow["kind"],
    more: Partial<typeof accountActions.$inferInsert> & { reason: string },
    tx: Pick<Deps["db"], "insert"> = this.db,
  ) {
    return tx
      .insert(accountActions)
      .values({ id: this.deps.ids.next(), userId, actorId, kind, ...more });
  }

  async warn(actorId: bigint, target: UserRow, body: WarnBody) {
    const message = body.message || null;
    await this.record(target.id, actorId, "warning", {
      rule: body.rule,
      message,
      reason: body.reason,
    });
    this.mail(warningEmail({ to: target.email, rule: ruleLabel(body.rule), message }));
  }

  async ban(actorId: bigint, target: UserRow, body: AccountBanBody) {
    const until = body.days === null ? null : new Date(Date.now() + body.days * DAY_MS);
    const message = body.message || null;
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ status: "suspended", bannedUntil: until })
        .where(eq(users.id, target.id));
      await this.record(
        target.id,
        actorId,
        "ban",
        { rule: body.rule, message, until, reason: body.reason },
        tx,
      );
      await revokeAllSessions(this.deps, tx, target.id);
    });
    this.mail(banEmail({ to: target.email, rule: ruleLabel(body.rule), message, until }));
  }

  /** Ends a ban (and stops a wipe): everything comes back as it was. */
  async unban(
    actorId: bigint | null,
    target: UserRow,
    reason: string,
    answer: string | null = null,
  ) {
    if (target.status !== "suspended") {
      throw badRequest("BAD_REQUEST", "That account isn't banned.");
    }
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ status: "active", bannedUntil: null, deletionScheduledAt: null })
        .where(and(eq(users.id, target.id), eq(users.status, "suspended")));
      await this.record(target.id, actorId, "unban", { reason }, tx);
    });
    this.mail(unbanEmail({ to: target.email, answer }));
  }

  /** Banned now, and deleted for good in 30 days. */
  async wipe(actorId: bigint, target: UserRow, reason: string) {
    const when = new Date(Date.now() + DELETION_GRACE_DAYS * DAY_MS);
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ status: "suspended", bannedUntil: null, deletionScheduledAt: when })
        .where(eq(users.id, target.id));
      await this.record(target.id, actorId, "wipe", { until: when, reason }, tx);
      await revokeAllSessions(this.deps, tx, target.id);
    });
    this.mail(wipeEmail({ to: target.email, when }));
  }

  /** Not deleted after all. The ban stays until it's lifted. */
  async stopWipe(actorId: bigint, target: UserRow, reason: string) {
    if (target.status !== "suspended" || !target.deletionScheduledAt) {
      throw badRequest("BAD_REQUEST", "That account isn't being deleted.");
    }
    await this.db.transaction(async (tx) => {
      await tx.update(users).set({ deletionScheduledAt: null }).where(eq(users.id, target.id));
      await this.record(target.id, actorId, "wipe_stopped", { reason }, tx);
    });
  }

  /** Bans whose time is up end by themselves. An account being deleted stays banned. */
  async sweep(now = new Date()): Promise<number> {
    const ended = await this.db
      .update(users)
      .set({ status: "active", bannedUntil: null })
      .where(
        and(
          eq(users.status, "suspended"),
          isNotNull(users.bannedUntil),
          lt(users.bannedUntil, now),
          isNull(users.deletionScheduledAt),
        ),
      )
      .returning({ id: users.id });
    return ended.length;
  }

  /**
   * Someone signing in to a banned account, once they've proved it's theirs: says why, until
   * when, and how to appeal. Returns the account, let back in, if the ban is over.
   */
  async checkAtSignIn(user: UserRow): Promise<UserRow> {
    if (user.status !== "suspended") return user;
    if (user.bannedUntil && user.bannedUntil <= new Date() && !user.deletionScheduledAt) {
      await this.sweep();
      return { ...user, status: "active", bannedUntil: null };
    }
    const [last] = await this.db
      .select()
      .from(accountActions)
      .where(and(eq(accountActions.userId, user.id), inArray(accountActions.kind, ["ban", "wipe"])))
      .orderBy(desc(accountActions.id))
      .limit(1);
    let appealToken: string | null = null;
    if (last && !last.appealStatus) {
      appealToken = randomToken();
      await this.deps.kv.set(
        `appeal:${sha256Hex(appealToken)}`,
        last.id.toString(),
        APPEAL_TTL_SECONDS,
      );
    }
    const ban: BanNotice = {
      rule: ruleLabel(last?.rule ?? null),
      message: last?.message ?? null,
      until: user.bannedUntil?.toISOString() ?? null,
      deletesAt: user.deletionScheduledAt?.toISOString() ?? null,
      appealToken,
      appeal: last?.appealStatus ?? null,
      answer: last?.appealAnswer ?? null,
    };
    const day = (d: Date) => d.toUTCString().slice(5, 16);
    throw new AppError(
      403,
      "ACCOUNT_SUSPENDED",
      user.deletionScheduledAt
        ? `This account will be deleted on ${day(user.deletionScheduledAt)}. ${ban.rule}.`
        : user.bannedUntil
          ? `This account is banned until ${day(user.bannedUntil)}. ${ban.rule}.`
          : `This account is banned. ${ban.rule}.`,
      { ban },
    );
  }

  /** An appeal, once for each ban. The token came with the sign-in that was refused. */
  async appeal(token: string, text: string) {
    const id = await this.deps.kv.take(`appeal:${sha256Hex(token)}`);
    const sent = id
      ? await this.db
          .update(accountActions)
          .set({ appealText: text, appealedAt: new Date(), appealStatus: "pending" })
          .where(and(eq(accountActions.id, BigInt(id)), isNull(accountActions.appealStatus)))
          .returning({ id: accountActions.id })
      : [];
    if (sent.length === 0) {
      throw badRequest("BAD_REQUEST", "Sign in again to send your appeal.");
    }
  }

  async appeals(status: "pending" | "accepted" | "rejected"): Promise<AdminAppeal[]> {
    const rows = await this.db
      .select()
      .from(accountActions)
      .where(eq(accountActions.appealStatus, status))
      .orderBy(status === "pending" ? accountActions.id : desc(accountActions.id))
      .limit(100);
    if (rows.length === 0) return [];
    const people = await this.db
      .select(summaryColumns)
      .from(users)
      .where(inArray(users.id, [...new Set(rows.map((r) => r.userId))]));
    const actions = await this.toActions(rows);
    return rows.flatMap((r, i) => {
      const who = people.find((p) => p.id === r.userId);
      const action = actions[i];
      return who && action ? [{ user: toUserSummary(who), action }] : [];
    });
  }

  /** The ban an appeal is about, if it's still waiting for an answer. */
  async waitingAppeal(id: bigint): Promise<ActionRow> {
    const [row] = await this.db
      .select()
      .from(accountActions)
      .where(and(eq(accountActions.id, id), eq(accountActions.appealStatus, "pending")))
      .limit(1);
    if (!row) throw badRequest("BAD_REQUEST", "That appeal was already answered.");
    return row;
  }

  async answerAppeal(
    actorId: bigint,
    row: ActionRow,
    target: UserRow,
    body: { accept: boolean; answer?: string; reason: string },
  ) {
    const answer = body.answer || null;
    const done = await this.db
      .update(accountActions)
      .set({
        appealStatus: body.accept ? "accepted" : "rejected",
        appealAnswer: answer,
        appealDecidedBy: actorId,
        appealDecidedAt: new Date(),
      })
      .where(and(eq(accountActions.id, row.id), eq(accountActions.appealStatus, "pending")))
      .returning({ id: accountActions.id });
    if (done.length === 0) throw badRequest("BAD_REQUEST", "That appeal was already answered.");
    if (!body.accept) this.mail(appealRejectedEmail({ to: target.email, answer }));
    // Already let back in (the ban ran out meanwhile): the answer is all that's left.
    else if (target.status === "suspended") await this.unban(actorId, target, body.reason, answer);
  }

  async history(userId: bigint): Promise<AccountAction[]> {
    const rows = await this.db
      .select()
      .from(accountActions)
      .where(eq(accountActions.userId, userId))
      .orderBy(desc(accountActions.id))
      .limit(50);
    return this.toActions(rows);
  }

  private async toActions(rows: ActionRow[]): Promise<AccountAction[]> {
    const ids = [...new Set(rows.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
    const staff = ids.length
      ? await this.db.select(summaryColumns).from(users).where(inArray(users.id, ids))
      : [];
    return rows.map((r) => {
      const by = staff.find((p) => p.id === r.actorId);
      return {
        id: r.id.toString(),
        kind: r.kind,
        rule: (r.rule as BanRule | null) ?? null,
        message: r.message,
        until: r.until?.toISOString() ?? null,
        by: by ? toUserSummary(by) : null,
        reason: r.reason,
        createdAt: r.createdAt.toISOString(),
        seenAt: r.seenAt?.toISOString() ?? null,
        appeal:
          r.appealStatus && r.appealText && r.appealedAt
            ? {
                text: r.appealText,
                at: r.appealedAt.toISOString(),
                status: r.appealStatus,
                answer: r.appealAnswer,
              }
            : null,
      };
    });
  }

  async warningCounts(ids: bigint[]) {
    return this.db
      .select({ id: accountActions.userId, n: sql<number>`count(*)::int` })
      .from(accountActions)
      .where(and(eq(accountActions.kind, "warning"), inArray(accountActions.userId, ids)))
      .groupBy(accountActions.userId);
  }

  /** Warnings this person hasn't been shown yet. */
  async myWarnings(userId: bigint): Promise<MyWarning[]> {
    const rows = await this.db
      .select()
      .from(accountActions)
      .where(
        and(
          eq(accountActions.userId, userId),
          eq(accountActions.kind, "warning"),
          isNull(accountActions.seenAt),
        ),
      )
      .orderBy(accountActions.id)
      .limit(10);
    return rows.map((r) => ({
      id: r.id.toString(),
      rule: ruleLabel(r.rule),
      message: r.message,
      at: r.createdAt.toISOString(),
    }));
  }

  async seeWarning(userId: bigint, id: bigint) {
    await this.db
      .update(accountActions)
      .set({ seenAt: new Date() })
      .where(
        and(
          eq(accountActions.id, id),
          eq(accountActions.userId, userId),
          isNull(accountActions.seenAt),
        ),
      );
  }
}
