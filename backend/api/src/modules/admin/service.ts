import type {
  AccountBanBody,
  AdminOverview,
  AdminReport,
  AdminUser,
  AdminUserDetail,
  AdminUserUpdate,
  MyVerification,
  ReportDecision,
  ReservedHandle,
  StaffAction,
  StaffRole,
  VerificationRequest,
  VerificationRequestBody,
  WarnBody,
  WipeBody,
} from "@realm/contracts";
import { isMinor } from "@realm/contracts";
import { and, desc, eq, ilike, inArray, isNull, or, schema, sql } from "@realm/db";
import { randomToken, sha256Hex } from "@realm/server-core";
import type { Deps } from "../../deps";
import { AppError, badRequest, forbidden, notFound } from "../../lib/errors";
import { summaryColumns, toUserSummary } from "../../lib/serialize-spaces";
import { revokeAllSessions } from "../../lib/sessions";
import { passwordResetEmail } from "../auth/emails";
import { FAMOUS_HANDLES } from "../auth/famous";
import { handleForms } from "../auth/reserved";
import { BanService } from "./bans";

const {
  users,
  posts,
  comments,
  messages,
  reports,
  feedback,
  follows,
  verificationRequests,
  reservedHandles,
  staffActions,
  accountActions,
  passwordResets,
} = schema;

export const RANK: Record<StaffRole, number> = { support: 1, moderator: 2, admin: 3, owner: 4 };

/** Asking again after a no: a month later. */
const RETRY_AFTER_MS = 30 * 24 * 3600 * 1000;
const MESSAGE_HIDDEN = 1;

/**
 * Realm's own staff tools, and the verification people ask for. Every change needs a reason and
 * lands in the staff record for good. Support staff help people sign in; moderators handle
 * reports, warnings and bans of up to 30 days; admins also ban for good, answer appeals, verify
 * and give out kept-back names; the owner also chooses staff and wipes accounts. Nobody acts on
 * themselves, or on staff at their own level or above.
 */
export class AdminService {
  readonly bans: BanService;
  constructor(private readonly deps: Deps) {
    this.bans = new BanService(deps);
  }

  private get db() {
    return this.deps.db;
  }

  /** Who's staff, read fresh each time (never from a cached session). */
  async staffOf(userId: bigint): Promise<{ role: StaffRole; twoStep: boolean } | null> {
    const [row] = await this.db
      .select({ role: users.staffRole, status: users.status, mfa: users.mfaSecret })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (row?.status !== "active" || !row.role) return null;
    return { role: row.role, twoStep: row.mfa !== null };
  }

  /**
   * The account staff are about to act on. Refuses yourself, and anyone at your own level or
   * above, so a moderator can't ban a moderator and nobody can touch the owner.
   */
  private async targetFor(actorId: bigint, actorRole: StaffRole, targetId: bigint) {
    if (actorId === targetId) throw forbidden("You can't do that to your own account.");
    const [target] = await this.db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!target || target.deletedAt) throw notFound("Account");
    if (target.staffRole && RANK[target.staffRole] >= RANK[actorRole]) {
      throw forbidden("You can't act on staff at your level or above.");
    }
    return target;
  }

  async log(
    actorId: bigint,
    action: string,
    targetType: string,
    targetId: string,
    detail: Record<string, unknown>,
    reason: string | null,
  ) {
    await this.db.insert(staffActions).values({
      id: this.deps.ids.next(),
      actorId,
      action,
      targetType,
      targetId,
      detail,
      reason,
    });
  }

  // ── Overview ──────────────────────────────────────────────────────────────

  async overview(): Promise<AdminOverview> {
    const [row] = await this.db
      .select({
        users: sql<number>`(select count(*)::int from ${users} where ${users.deletedAt} is null)`,
        newToday: sql<number>`(select count(*)::int from ${users} where ${users.createdAt} > now() - interval '1 day')`,
        posts: sql<number>`(select count(*)::int from ${posts} where ${posts.deletedAt} is null)`,
        openReports: sql<number>`(select count(*)::int from ${reports} where ${reports.status} = 'open' and ${reports.communityId} is null)`,
        openFeedback: sql<number>`(select count(*)::int from ${feedback} where ${feedback.handledAt} is null)`,
        pendingVerifications: sql<number>`(select count(*)::int from ${verificationRequests} where ${verificationRequests.status} = 'pending')`,
        suspended: sql<number>`(select count(*)::int from ${users} where ${users.status} = 'suspended')`,
        pendingAppeals: sql<number>`(select count(*)::int from ${accountActions} where ${accountActions.appealStatus} = 'pending')`,
        wiping: sql<number>`(select count(*)::int from ${users} where ${users.status} = 'suspended' and ${users.deletionScheduledAt} is not null)`,
      })
      .from(sql`(select 1) as one`);
    const byDay = await this.db
      .select({
        day: sql<string>`to_char(${users.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`,
        n: sql<number>`count(*)::int`,
      })
      .from(users)
      .where(sql`${users.createdAt} > now() - interval '15 days'`)
      .groupBy(sql`1`);
    const signups = Array.from({ length: 14 }, (_, i) => {
      const day = new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(0, 10);
      return { day, n: byDay.find((d) => d.day === day)?.n ?? 0 };
    });
    const none = {
      users: 0,
      newToday: 0,
      posts: 0,
      openReports: 0,
      openFeedback: 0,
      pendingVerifications: 0,
      suspended: 0,
      pendingAppeals: 0,
      wiping: 0,
    };
    return { ...(row ?? none), signups };
  }

  // ── Accounts ──────────────────────────────────────────────────────────────

  async users(
    viewerRole: StaffRole,
    q: string | undefined,
    filter: "all" | "verified" | "staff" | "suspended" | "warned",
  ): Promise<AdminUser[]> {
    const text = q?.trim().replace(/^@/, "");
    const like = text ? `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
    const rows = await this.db
      .select()
      .from(users)
      .where(
        and(
          isNull(users.deletedAt),
          like
            ? or(
                ilike(users.username, like),
                ilike(users.displayName, like),
                // Admins can find someone by email; moderators can't see emails at all.
                RANK[viewerRole] >= RANK.admin ? ilike(users.email, like) : undefined,
                // Support staff can look up the whole address someone wrote to them from.
                viewerRole === "support" && text?.includes("@")
                  ? sql`lower(${users.email}) = ${text.toLowerCase()}`
                  : undefined,
              )
            : undefined,
          filter === "verified" ? sql`${users.verified} is not null` : undefined,
          filter === "staff" ? sql`${users.staffRole} is not null` : undefined,
          filter === "suspended" ? eq(users.status, "suspended") : undefined,
          filter === "warned"
            ? inArray(
                users.id,
                this.db
                  .select({ id: accountActions.userId })
                  .from(accountActions)
                  .where(eq(accountActions.kind, "warning")),
              )
            : undefined,
        ),
      )
      .orderBy(desc(users.id))
      .limit(50);
    return this.toAdminUsers(rows, viewerRole);
  }

  private async toAdminUsers(
    rows: (typeof users.$inferSelect)[],
    viewerRole: StaffRole,
  ): Promise<AdminUser[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const followers = await this.db
      .select({ id: follows.followeeId, n: sql<number>`count(*)::int` })
      .from(follows)
      .where(and(inArray(follows.followeeId, ids), eq(follows.status, "active")))
      .groupBy(follows.followeeId);
    const postCounts = await this.db
      .select({ id: posts.authorId, n: sql<number>`count(*)::int` })
      .from(posts)
      .where(and(inArray(posts.authorId, ids), isNull(posts.deletedAt)))
      .groupBy(posts.authorId);
    const against = await this.db
      .select({ id: reports.targetId, n: sql<number>`count(*)::int` })
      .from(reports)
      .where(and(eq(reports.targetType, "user"), inArray(reports.targetId, ids)))
      .groupBy(reports.targetId);
    const warned = await this.bans.warningCounts(ids);
    const n = (list: { id: bigint; n: number }[], id: bigint) =>
      list.find((x) => x.id === id)?.n ?? 0;
    return rows.map((u) => ({
      user: toUserSummary(u),
      email:
        RANK[viewerRole] >= RANK.admin
          ? u.email
          : viewerRole === "support"
            ? u.email.replace(/^(.).*@/, "$1***@")
            : null,
      status: u.status,
      accountKind: u.accountKind,
      verified: u.verified ?? null,
      staff: u.staffRole ?? null,
      teen: isMinor(u.birthDate),
      emailVerified: u.emailVerifiedAt !== null,
      createdAt: u.createdAt.toISOString(),
      followers: n(followers, u.id),
      posts: n(postCounts, u.id),
      reportsAgainst: n(against, u.id),
      bannedUntil: u.bannedUntil?.toISOString() ?? null,
      deletesAt: u.deletionScheduledAt?.toISOString() ?? null,
      warnings: n(warned, u.id),
      twoStep: u.mfaSecret !== null,
    }));
  }

  async updateUser(
    actorId: bigint,
    actorRole: StaffRole,
    targetId: bigint,
    body: AdminUserUpdate,
  ): Promise<AdminUser> {
    if (RANK[actorRole] < RANK.admin) {
      throw forbidden("Only admins can verify accounts or change usernames.");
    }
    if (body.staff !== undefined && actorRole !== "owner") {
      throw forbidden("Only the owner can choose who's staff.");
    }
    // Your own badge or name: only the owner, who has nobody above them to ask.
    const own = actorId === targetId && actorRole === "owner" && body.staff === undefined;
    const target = own
      ? (await this.db.select().from(users).where(eq(users.id, targetId)).limit(1))[0]
      : await this.targetFor(actorId, actorRole, targetId);
    if (!target) throw notFound("Account");

    const changes: Record<string, { before: unknown; after: unknown }> = {};
    const set: Partial<typeof users.$inferInsert> = {};
    if (body.verified !== undefined && body.verified !== target.verified) {
      set.verified = body.verified;
      set.verifiedAt = body.verified ? new Date() : null;
      changes.verified = { before: target.verified, after: body.verified };
    }
    if (body.staff !== undefined && body.staff !== target.staffRole) {
      set.staffRole = body.staff;
      changes.staff = { before: target.staffRole, after: body.staff };
    }
    if (body.username !== undefined && body.username !== target.username) {
      // Staff can give a kept-back name, but only to a verified account (or Realm's own).
      const forms = handleForms(body.username);
      const kept = [...forms].some((f) => FAMOUS_HANDLES[f]);
      const verified = set.verified ?? target.verified;
      if (kept && !verified) {
        throw badRequest("BAD_REQUEST", "Verify the account before giving it a kept-back name.");
      }
      const [taken] = await this.db
        .select({ id: users.id })
        .from(users)
        .where(
          and(sql`lower(${users.username}) = ${body.username}`, sql`${users.id} <> ${targetId}`),
        )
        .limit(1);
      if (taken) throw new AppError(409, "USERNAME_TAKEN", "Someone already has that username.");
      set.username = body.username;
      changes.username = { before: target.username, after: body.username };
    }
    if (Object.keys(set).length === 0) {
      return (await this.toAdminUsers([target], actorRole))[0] as AdminUser;
    }

    await this.db.transaction(async (tx) => {
      await tx.update(users).set(set).where(eq(users.id, targetId));
      if (set.username) {
        await tx
          .update(reservedHandles)
          .set({ claimedBy: targetId })
          .where(inArray(reservedHandles.handle, [...handleForms(set.username)]));
      }
    });
    await this.log(actorId, "user.update", "user", targetId.toString(), changes, body.reason);
    const [after] = await this.db.select().from(users).where(eq(users.id, targetId)).limit(1);
    return (
      await this.toAdminUsers([after as typeof users.$inferSelect], actorRole)
    )[0] as AdminUser;
  }

  /** One account, with everything staff have done about it. */
  async user(viewerRole: StaffRole, targetId: bigint): Promise<AdminUserDetail> {
    const [row] = await this.db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!row || row.deletedAt) throw notFound("Account");
    const [account] = await this.toAdminUsers([row], viewerRole);
    return { account: account as AdminUser, history: await this.bans.history(targetId) };
  }

  async warn(actorId: bigint, role: StaffRole, targetId: bigint, body: WarnBody) {
    const target = await this.targetFor(actorId, role, targetId);
    await this.bans.warn(actorId, target, body);
    const id = targetId.toString();
    await this.log(actorId, "user.warn", "user", id, { rule: body.rule }, body.reason);
  }

  async ban(actorId: bigint, role: StaffRole, targetId: bigint, body: AccountBanBody) {
    const target = await this.targetFor(actorId, role, targetId);
    this.canSetBan(role, target, body.days);
    await this.bans.ban(actorId, target, body);
    const detail = { rule: body.rule, days: body.days };
    await this.log(actorId, "user.ban", "user", targetId.toString(), detail, body.reason);
  }

  private canSetBan(role: StaffRole, target: typeof users.$inferSelect, days: number | null) {
    if (target.deletionScheduledAt && target.status === "suspended") {
      throw badRequest("BAD_REQUEST", "That account is already being deleted.");
    }
    if (RANK[role] >= RANK.admin) return;
    if (days === null) throw forbidden("Only admins can ban someone for good.");
    // A longer ban an admin gave can't be swapped for a short one.
    if (target.status === "suspended") {
      throw forbidden("They're already banned. Only admins can change a ban.");
    }
  }

  async unban(actorId: bigint, role: StaffRole, targetId: bigint, reason: string) {
    const target = await this.targetFor(actorId, role, targetId);
    if (target.deletionScheduledAt && role !== "owner") {
      throw forbidden("Only the owner can stop an account being deleted.");
    }
    await this.bans.unban(actorId, target, reason);
    await this.log(actorId, "user.unban", "user", targetId.toString(), {}, reason);
  }

  /** The owner only. Their two-step code was checked by the caller. */
  async wipe(actorId: bigint, role: StaffRole, targetId: bigint, body: WipeBody) {
    const target = await this.wipeTarget(actorId, role, targetId, body.username);
    await this.bans.wipe(actorId, target, body.reason);
    const detail = { username: target.username };
    await this.log(actorId, "user.wipe", "user", targetId.toString(), detail, body.reason);
  }

  /** Checked before the two-step code is, so a typo doesn't use the code up. */
  async wipeTarget(actorId: bigint, role: StaffRole, targetId: bigint, username: string) {
    const target = await this.targetFor(actorId, role, targetId);
    if (username.replace(/^@/, "").toLowerCase() !== target.username.toLowerCase()) {
      throw badRequest("BAD_REQUEST", "That isn't their username. Type it exactly.");
    }
    if (target.staffRole) throw forbidden("Take them off the staff first.");
    return target;
  }

  async stopWipe(actorId: bigint, role: StaffRole, targetId: bigint, reason: string) {
    const target = await this.targetFor(actorId, role, targetId);
    await this.bans.stopWipe(actorId, target, reason);
    await this.log(actorId, "user.wipe_stop", "user", targetId.toString(), {}, reason);
  }

  /** Emails them a link to pick a new password. Staff never see the link. */
  async sendReset(actorId: bigint, role: StaffRole, targetId: bigint, reason: string) {
    const target = await this.targetFor(actorId, role, targetId);
    if (target.status !== "active") throw badRequest("BAD_REQUEST", "That account isn't active.");
    const token = randomToken();
    await this.db.insert(passwordResets).values({
      tokenHash: sha256Hex(token),
      userId: target.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const link = new URL("/reset", this.deps.config.REALM_WEB_ORIGIN);
    link.searchParams.set("token", token);
    this.deps.mailer
      .send(passwordResetEmail({ to: target.email, link: link.toString() }))
      .catch((err) => this.deps.logger.error({ err }, "mail send failed"));
    await this.log(actorId, "user.send_reset", "user", targetId.toString(), {}, reason);
  }

  async decideAppeal(
    actorId: bigint,
    role: StaffRole,
    id: bigint,
    body: { accept: boolean; answer?: string; reason: string },
  ) {
    const row = await this.bans.waitingAppeal(id);
    const target = await this.targetFor(actorId, role, row.userId);
    if ((row.kind === "wipe" || target.deletionScheduledAt) && role !== "owner") {
      throw forbidden("Only the owner can answer an appeal about deleting an account.");
    }
    await this.bans.answerAppeal(actorId, row, target, body);
    const action = body.accept ? "appeal.accept" : "appeal.reject";
    const detail = { appeal: id.toString() };
    await this.log(actorId, action, "user", row.userId.toString(), detail, body.reason);
  }

  async signOutEverywhere(actorId: bigint, role: StaffRole, targetId: bigint, reason: string) {
    await this.targetFor(actorId, role, targetId);
    const count = await this.db.transaction((tx) => revokeAllSessions(this.deps, tx, targetId));
    await this.log(
      actorId,
      "user.sign_out",
      "user",
      targetId.toString(),
      { sessions: count },
      reason,
    );
  }

  // ── Verification ──────────────────────────────────────────────────────────

  private async toRequests(
    rows: (typeof verificationRequests.$inferSelect)[],
  ): Promise<VerificationRequest[]> {
    if (rows.length === 0) return [];
    const people = await this.db
      .select(summaryColumns)
      .from(users)
      .where(inArray(users.id, [...new Set(rows.map((r) => r.userId))]));
    return rows.flatMap((r) => {
      const who = people.find((p) => p.id === r.userId);
      if (!who) return [];
      return [
        {
          id: r.id.toString(),
          user: toUserSummary(who),
          kind: r.kind === "business" ? "business" : "notable",
          realName: r.realName,
          category: r.category,
          links: r.links,
          note: r.note,
          status: r.status,
          reason: r.reason,
          createdAt: r.createdAt.toISOString(),
          decidedAt: r.decidedAt?.toISOString() ?? null,
        } satisfies VerificationRequest,
      ];
    });
  }

  async myVerification(userId: bigint): Promise<MyVerification> {
    const [me] = await this.db
      .select({ verified: users.verified })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const [latest] = await this.db
      .select()
      .from(verificationRequests)
      .where(eq(verificationRequests.userId, userId))
      .orderBy(desc(verificationRequests.id))
      .limit(1);
    const request = latest ? ((await this.toRequests([latest]))[0] ?? null) : null;
    const canApply =
      !me?.verified &&
      (!latest ||
        (latest.status === "rejected" &&
          Date.now() - (latest.decidedAt?.getTime() ?? 0) > RETRY_AFTER_MS));
    return { verified: me?.verified ?? null, request, canApply };
  }

  async requestVerification(
    userId: bigint,
    body: VerificationRequestBody,
  ): Promise<MyVerification> {
    const now = await this.myVerification(userId);
    if (!now.canApply) {
      throw badRequest(
        "BAD_REQUEST",
        now.verified
          ? "You're already verified."
          : now.request?.status === "pending"
            ? "Your request is being looked at."
            : "You can ask again a month after the last answer.",
      );
    }
    await this.db.insert(verificationRequests).values({
      id: this.deps.ids.next(),
      userId,
      kind: body.kind,
      realName: body.realName,
      category: body.category,
      links: body.links,
      note: body.note ?? null,
    });
    return this.myVerification(userId);
  }

  async verificationQueue(
    status: "pending" | "approved" | "rejected",
  ): Promise<VerificationRequest[]> {
    const rows = await this.db
      .select()
      .from(verificationRequests)
      .where(eq(verificationRequests.status, status))
      .orderBy(status === "pending" ? verificationRequests.id : desc(verificationRequests.id))
      .limit(100);
    return this.toRequests(rows);
  }

  async decideVerification(actorId: bigint, requestId: bigint, approve: boolean, reason?: string) {
    const [req] = await this.db
      .select()
      .from(verificationRequests)
      .where(eq(verificationRequests.id, requestId))
      .limit(1);
    if (!req) throw notFound("Request");
    if (req.status !== "pending")
      throw badRequest("BAD_REQUEST", "That request was already answered.");
    await this.db.transaction(async (tx) => {
      await tx
        .update(verificationRequests)
        .set({
          status: approve ? "approved" : "rejected",
          decidedBy: actorId,
          decidedAt: new Date(),
          reason: approve ? null : (reason ?? "We couldn't confirm it's you from the links given."),
        })
        .where(eq(verificationRequests.id, requestId));
      if (approve) {
        await tx
          .update(users)
          .set({ verified: req.kind, verifiedAt: new Date() })
          .where(eq(users.id, req.userId));
      }
    });
    await this.log(
      actorId,
      approve ? "verification.approve" : "verification.reject",
      "user",
      req.userId.toString(),
      { request: requestId.toString(), kind: req.kind },
      reason ?? null,
    );
  }

  // ── Kept-back names ───────────────────────────────────────────────────────

  async reserved(q?: string): Promise<{ items: ReservedHandle[]; builtInCount: number }> {
    const text = q?.toLowerCase().replace(/[^a-z0-9]/g, "") ?? "";
    const rows = await this.db
      .select()
      .from(reservedHandles)
      .orderBy(desc(reservedHandles.createdAt))
      .limit(200);
    const claimers = rows.flatMap((r) => (r.claimedBy ? [r.claimedBy] : []));
    const people = claimers.length
      ? await this.db.select(summaryColumns).from(users).where(inArray(users.id, claimers))
      : [];
    const added: ReservedHandle[] = rows
      .filter((r) => !text || r.handle.includes(text) || r.label.toLowerCase().includes(text))
      .map((r) => {
        const who = people.find((p) => p.id === r.claimedBy);
        return {
          handle: r.handle,
          label: r.label,
          builtIn: false,
          claimedBy: who ? toUserSummary(who) : null,
        };
      });
    const builtIn: ReservedHandle[] = text
      ? Object.entries(FAMOUS_HANDLES)
          .filter(([h, label]) => h.includes(text) || label.toLowerCase().includes(text))
          .slice(0, 50)
          .map(([handle, label]) => ({ handle, label, builtIn: true, claimedBy: null }))
      : [];
    return { items: [...added, ...builtIn], builtInCount: Object.keys(FAMOUS_HANDLES).length };
  }

  async reserve(actorId: bigint, handle: string, label: string) {
    const core = handle.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (core.length < 2) throw badRequest("BAD_REQUEST", "That name is too short.");
    await this.db
      .insert(reservedHandles)
      .values({ handle: core, label, addedBy: actorId })
      .onConflictDoUpdate({ target: reservedHandles.handle, set: { label } });
    await this.log(actorId, "reserved.add", "handle", core, { label }, null);
  }

  async unreserve(actorId: bigint, handle: string) {
    const core = handle.toLowerCase().replace(/[^a-z0-9]/g, "");
    await this.db.delete(reservedHandles).where(eq(reservedHandles.handle, core));
    await this.log(actorId, "reserved.remove", "handle", core, {}, null);
  }

  // ── Reports (Realm-wide, not a Space's own) ───────────────────────────────

  async reports(status: "open" | "actioned" | "dismissed"): Promise<AdminReport[]> {
    const rows = await this.db
      .select({ r: reports, reporter: summaryColumns })
      .from(reports)
      .innerJoin(users, eq(users.id, reports.reporterId))
      .where(and(eq(reports.status, status), isNull(reports.communityId)))
      .orderBy(status === "open" ? reports.id : desc(reports.id))
      .limit(100);
    const owners = new Map<string, bigint>();
    for (const { r } of rows) {
      const owner = (await this.ownerOf(r.targetType, r.targetId)) ?? this.provenAuthor(r);
      if (owner) owners.set(r.id.toString(), owner);
    }
    const people = owners.size
      ? await this.db
          .select(summaryColumns)
          .from(users)
          .where(inArray(users.id, [...owners.values()]))
      : [];
    return rows.map(({ r, reporter }) => {
      const owner = people.find((p) => p.id === owners.get(r.id.toString()));
      return {
        id: r.id.toString(),
        targetType: r.targetType,
        targetId: r.targetId.toString(),
        reason: r.reason,
        details: r.details,
        reporter: toUserSummary(reporter),
        owner: owner ? toUserSummary(owner) : null,
        evidence: r.evidence,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  /** An end-to-end encrypted message's author: proven by the report, as the server has no copy. */
  private provenAuthor(report: typeof reports.$inferSelect): bigint | null {
    const e = report.evidence as { verified?: unknown; authorId?: unknown };
    return e.verified === true && typeof e.authorId === "string" && /^\d{1,20}$/.test(e.authorId)
      ? BigInt(e.authorId)
      : null;
  }

  private async ownerOf(type: string, id: bigint): Promise<bigint | null> {
    if (type === "user") return id;
    const table =
      type === "post"
        ? posts
        : type === "comment"
          ? comments
          : type === "message"
            ? messages
            : null;
    if (!table) return null;
    const [row] = await this.db
      .select({ authorId: table.authorId })
      .from(table)
      .where(eq(table.id, id))
      .limit(1);
    return row?.authorId ?? null;
  }

  async decideReport(
    actorId: bigint,
    role: StaffRole,
    reportId: bigint,
    { action, rule = "other", days, message, reason }: ReportDecision,
  ) {
    const [report] = await this.db.select().from(reports).where(eq(reports.id, reportId)).limit(1);
    if (!report || report.communityId) throw notFound("Report");
    const owner =
      (await this.ownerOf(report.targetType, report.targetId)) ?? this.provenAuthor(report);
    // Checked before anything changes, so a refusal doesn't leave it half done.
    let target: typeof users.$inferSelect | null = null;
    if (action === "warn" || action === "ban") {
      if (!owner) throw badRequest("BAD_REQUEST", "Realm can't tell whose account that is.");
      target = await this.targetFor(actorId, role, owner);
      if (action === "ban") {
        if (days === undefined) throw badRequest("BAD_REQUEST", "Say how long the ban is.");
        this.canSetBan(role, target, days);
      }
    }
    if (action !== "dismiss") {
      const now = new Date();
      if (report.targetType === "post") {
        await this.db.update(posts).set({ removedAt: now }).where(eq(posts.id, report.targetId));
      } else if (report.targetType === "comment") {
        await this.db
          .update(comments)
          .set({ removedAt: now })
          .where(eq(comments.id, report.targetId));
      } else if (report.targetType === "message") {
        await this.db
          .update(messages)
          .set({ flags: sql`${messages.flags} | ${MESSAGE_HIDDEN}` })
          .where(eq(messages.id, report.targetId));
      }
    }
    if (target && action === "warn") {
      await this.bans.warn(actorId, target, { rule, message, reason });
    }
    if (target && action === "ban" && days !== undefined) {
      await this.bans.ban(actorId, target, { rule, days, message, reason });
    }
    // Every open report on the same thing is settled together.
    await this.db
      .update(reports)
      .set({
        status: action === "dismiss" ? "dismissed" : "actioned",
        handledBy: actorId,
        handledAt: new Date(),
      })
      .where(
        and(
          eq(reports.targetType, report.targetType),
          eq(reports.targetId, report.targetId),
          eq(reports.status, "open"),
          isNull(reports.communityId),
        ),
      );
    await this.log(
      actorId,
      `report.${action}`,
      report.targetType,
      report.targetId.toString(),
      { report: reportId.toString(), owner: owner?.toString() ?? null },
      reason,
    );
  }

  // ── The record ────────────────────────────────────────────────────────────

  async staffLog(): Promise<StaffAction[]> {
    const rows = await this.db
      .select({ a: staffActions, actor: summaryColumns })
      .from(staffActions)
      .innerJoin(users, eq(users.id, staffActions.actorId))
      .orderBy(desc(staffActions.id))
      .limit(200);
    const aboutId = (a: (typeof rows)[number]["a"]) => {
      const owner = (a.detail as { owner?: unknown }).owner;
      const id = a.targetType === "user" ? a.targetId : owner;
      return typeof id === "string" && /^\d{1,19}$/.test(id) ? BigInt(id) : null;
    };
    const ids = [...new Set(rows.flatMap(({ a }) => aboutId(a) ?? []))];
    const people = ids.length
      ? await this.db.select(summaryColumns).from(users).where(inArray(users.id, ids))
      : [];
    const about = (a: (typeof rows)[number]["a"]) => {
      const id = aboutId(a);
      const who = id === null ? undefined : people.find((p) => p.id === id);
      return who ? toUserSummary(who) : null;
    };
    return rows.map(({ a, actor }) => ({
      id: a.id.toString(),
      actor: toUserSummary(actor),
      about: about(a),
      action: a.action,
      targetType: a.targetType,
      targetId: a.targetId,
      detail: a.detail,
      reason: a.reason,
      createdAt: a.createdAt.toISOString(),
    }));
  }
}
