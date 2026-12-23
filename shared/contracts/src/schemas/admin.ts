import { z } from "zod";
import { Snowflake } from "../ids";
import { IsoDateTime } from "./common";
import { Sound } from "./music";
import { FeedbackKind, ReportReason } from "./safety";
import { StaffRole, Username, UserSummary, VerifiedKind } from "./users";

/**
 * Verification (the badge) and Realm's admin pages: the people who ask to be verified, the
 * famous names kept for their owners, reports to act on, and a record of every staff action.
 */

// ── Asking to be verified ─────────────────────────────────────────────────────────

export const VerificationStatus = z.enum(["pending", "approved", "rejected"]);
export type VerificationStatus = z.infer<typeof VerificationStatus>;

const HttpsLink = z.url({ protocol: /^https$/, message: "Use full https:// links" }).max(300);

export const VerificationRequestBody = z
  .object({
    /** A notable person (an artist, creator, athlete, public figure) or a business or brand. */
    kind: z.enum(["notable", "business"]),
    realName: z.string().trim().min(2).max(80),
    category: z.string().trim().min(2).max(40),
    /** Where the public already knows them: official site, other verified accounts, news. */
    links: z.array(HttpsLink).min(1, "Add at least one link").max(5),
    note: z.string().trim().max(500).optional(),
  })
  .meta({ id: "VerificationRequestBody" });
export type VerificationRequestBody = z.infer<typeof VerificationRequestBody>;

export const VerificationRequest = z
  .object({
    id: Snowflake,
    user: UserSummary,
    kind: z.enum(["notable", "business"]),
    realName: z.string(),
    category: z.string(),
    links: z.array(z.string()),
    note: z.string().nullable(),
    status: VerificationStatus,
    reason: z.string().nullable(),
    createdAt: IsoDateTime,
    decidedAt: IsoDateTime.nullable(),
  })
  .meta({ id: "VerificationRequest" });
export type VerificationRequest = z.infer<typeof VerificationRequest>;

/** Your own verification: whether you have the badge, and your latest request. */
export const MyVerification = z
  .object({
    verified: VerifiedKind.nullable(),
    request: VerificationRequest.nullable(),
    /** You can ask (again) now: not while one is waiting, and 30 days after a no. */
    canApply: z.boolean(),
  })
  .meta({ id: "MyVerification" });
export type MyVerification = z.infer<typeof MyVerification>;

// ── Admin ─────────────────────────────────────────────────────────────────────────

export const AdminOverview = z
  .object({
    users: z.number().int(),
    newToday: z.number().int(),
    posts: z.number().int(),
    openReports: z.number().int(),
    openFeedback: z.number().int(),
    pendingVerifications: z.number().int(),
    suspended: z.number().int(),
    pendingAppeals: z.number().int(),
    /** Accounts that will be deleted for good when their 30 days are up. */
    wiping: z.number().int(),
    /** New accounts on each of the last 14 days, oldest first. */
    signups: z.array(z.object({ day: z.string(), n: z.number().int() })),
  })
  .meta({ id: "AdminOverview" });
export type AdminOverview = z.infer<typeof AdminOverview>;

export const AdminUser = z
  .object({
    user: UserSummary,
    /** Admins see it in full, support staff with the middle hidden, moderators not at all. */
    email: z.string().nullable(),
    status: z.enum(["active", "suspended", "deactivated", "deleted"]),
    accountKind: z.enum(["personal", "business"]),
    verified: VerifiedKind.nullable(),
    staff: StaffRole.nullable(),
    teen: z.boolean(),
    emailVerified: z.boolean(),
    createdAt: IsoDateTime,
    followers: z.number().int(),
    posts: z.number().int(),
    reportsAgainst: z.number().int(),
    /** When a ban ends by itself; null is a ban with no end, or no ban. */
    bannedUntil: IsoDateTime.nullable(),
    /** Being deleted for good at this time, unless it's stopped first. */
    deletesAt: IsoDateTime.nullable(),
    warnings: z.number().int(),
    twoStep: z.boolean(),
  })
  .meta({ id: "AdminUser" });
export type AdminUser = z.infer<typeof AdminUser>;

export const AdminUserList = z.object({ items: z.array(AdminUser) }).meta({ id: "AdminUserList" });

export const AdminUserQuery = z.object({
  q: z.string().trim().max(80).optional(),
  filter: z.enum(["all", "verified", "staff", "suspended", "warned"]).default("all"),
});

// ── Warnings, bans and appeals ───────────────────────────────────────────────────

/** What someone did, in the words they're shown. */
export const BAN_RULES = {
  spam: "Spam",
  scam: "Scams or fraud",
  harassment: "Harassment or bullying",
  hate: "Hate speech",
  violence: "Violence or threats",
  nudity: "Nudity or sexual content",
  child_safety: "Child safety",
  self_harm: "Promoting self-harm",
  illegal: "Illegal things",
  impersonation: "Pretending to be someone else",
  underage: "Under the age to use Realm",
  other: "Breaking Realm's rules",
} as const;
export const BanRule = z.enum(Object.keys(BAN_RULES) as [keyof typeof BAN_RULES]);
export type BanRule = z.infer<typeof BanRule>;

/** How long a ban can last. Null has no end, and only admins can give one. */
export const BAN_DAYS = [1, 7, 30] as const;
export const BanDays = z.union([z.literal(1), z.literal(7), z.literal(30)]).nullable();
export type BanDays = z.infer<typeof BanDays>;

const StaffReason = z.string().trim().min(3, "Say why, for the record").max(300);
/** More about it, shown to the person. */
const ToThem = z.string().trim().max(500).optional();

export const WarnBody = z
  .object({ rule: BanRule, message: ToThem, reason: StaffReason })
  .meta({ id: "WarnBody" });
export type WarnBody = z.infer<typeof WarnBody>;
export const AccountBanBody = z
  .object({ rule: BanRule, days: BanDays, message: ToThem, reason: StaffReason })
  .meta({ id: "AccountBanBody" });
export type AccountBanBody = z.infer<typeof AccountBanBody>;

/** Deleting someone's account for good: their username typed out, and a fresh two-step code. */
export const WipeBody = z
  .object({
    username: z.string().trim().min(1).max(40),
    code: z.string().trim().min(6).max(20),
    reason: StaffReason,
  })
  .meta({ id: "WipeBody" });
export type WipeBody = z.infer<typeof WipeBody>;

export const AccountActionKind = z.enum(["warning", "ban", "unban", "wipe", "wipe_stopped"]);

/** One step in an account's history with Realm's staff. */
export const AccountAction = z
  .object({
    id: Snowflake,
    kind: AccountActionKind,
    rule: BanRule.nullable(),
    message: z.string().nullable(),
    until: IsoDateTime.nullable(),
    by: UserSummary.nullable(),
    reason: z.string(),
    createdAt: IsoDateTime,
    seenAt: IsoDateTime.nullable(),
    appeal: z
      .object({
        text: z.string(),
        at: IsoDateTime,
        status: z.enum(["pending", "accepted", "rejected"]),
        answer: z.string().nullable(),
      })
      .nullable(),
  })
  .meta({ id: "AccountAction" });
export type AccountAction = z.infer<typeof AccountAction>;

export const AdminUserDetail = z
  .object({ account: AdminUser, history: z.array(AccountAction) })
  .meta({ id: "AdminUserDetail" });
export type AdminUserDetail = z.infer<typeof AdminUserDetail>;

export const AdminAppeal = z
  .object({ user: UserSummary, action: AccountAction })
  .meta({ id: "AdminAppeal" });
export type AdminAppeal = z.infer<typeof AdminAppeal>;
export const AdminAppealList = z
  .object({ items: z.array(AdminAppeal) })
  .meta({ id: "AdminAppealList" });

export const AppealDecision = z
  .object({
    accept: z.boolean(),
    /** Sent to the person. */
    answer: z.string().trim().max(500).optional(),
    reason: StaffReason,
  })
  .meta({ id: "AppealDecision" });

/** Sent with ACCOUNT_SUSPENDED once the password or code was right, and only then. */
export const BanNotice = z
  .object({
    rule: z.string(),
    message: z.string().nullable(),
    until: IsoDateTime.nullable(),
    /** Being deleted for good at this time. */
    deletesAt: IsoDateTime.nullable(),
    /** Lets them appeal, for an hour; null when they can't (any more). */
    appealToken: z.string().nullable(),
    appeal: z.enum(["pending", "accepted", "rejected"]).nullable(),
    answer: z.string().nullable(),
  })
  .meta({ id: "BanNotice" });
export type BanNotice = z.infer<typeof BanNotice>;

export const AppealBody = z
  .object({
    token: z.string().min(20).max(200),
    text: z.string().trim().min(10, "Tell us a little more").max(1000),
  })
  .meta({ id: "AppealBody" });

/** A warning the person hasn't seen yet. */
export const MyWarning = z
  .object({ id: Snowflake, rule: z.string(), message: z.string().nullable(), at: IsoDateTime })
  .meta({ id: "MyWarning" });
export type MyWarning = z.infer<typeof MyWarning>;
export const MyWarnings = z.object({ items: z.array(MyWarning) }).meta({ id: "MyWarnings" });

/** What staff can change on an account. Every change needs a reason, kept in the record. */
export const AdminUserUpdate = z
  .object({
    verified: VerifiedKind.nullable().optional(),
    /** The owner only, and never another owner. */
    staff: StaffRole.exclude(["owner"]).nullable().optional(),
    /** Admins only: may give a reserved name to a verified account. */
    username: Username.optional(),
    reason: z.string().trim().min(3, "Say why, for the record").max(300),
  })
  .meta({ id: "AdminUserUpdate" });
export type AdminUserUpdate = z.infer<typeof AdminUserUpdate>;

export const VerificationDecision = z
  .object({
    approve: z.boolean(),
    /** Shown to them when it's a no. */
    reason: z.string().trim().max(300).optional(),
  })
  .meta({ id: "VerificationDecision" });

export const VerificationList = z
  .object({ items: z.array(VerificationRequest) })
  .meta({ id: "VerificationList" });

export const ReservedHandle = z
  .object({
    handle: z.string(),
    label: z.string(),
    /** Built into Realm (famous people, brands, Realm's own names), or added by staff. */
    builtIn: z.boolean(),
    claimedBy: UserSummary.nullable(),
  })
  .meta({ id: "ReservedHandle" });
export type ReservedHandle = z.infer<typeof ReservedHandle>;

export const ReservedList = z
  .object({ items: z.array(ReservedHandle), builtInCount: z.number().int() })
  .meta({ id: "ReservedList" });

export const ReserveBody = z
  .object({
    handle: z.string().trim().min(2).max(40),
    label: z.string().trim().min(2).max(80),
  })
  .meta({ id: "ReserveBody" });

export const AdminReport = z
  .object({
    id: Snowflake,
    targetType: z.enum(["user", "post", "comment", "message", "community"]),
    targetId: Snowflake,
    reason: ReportReason,
    details: z.string().nullable(),
    reporter: UserSummary,
    /** Whose content it is, when known. */
    owner: UserSummary.nullable(),
    /** What it said or showed when reported. */
    evidence: z.record(z.string(), z.unknown()),
    status: z.enum(["open", "actioned", "dismissed"]),
    createdAt: IsoDateTime,
  })
  .meta({ id: "AdminReport" });
export type AdminReport = z.infer<typeof AdminReport>;

export const AdminReportList = z
  .object({ items: z.array(AdminReport) })
  .meta({ id: "AdminReportList" });

/** Feedback people sent from Settings, for staff to read. */
export const AdminFeedback = z
  .object({
    id: Snowflake,
    user: UserSummary,
    kind: FeedbackKind,
    message: z.string(),
    /** Where it was sent from ("android/0.1.9"), when known. */
    client: z.string().nullable(),
    done: z.boolean(),
    createdAt: IsoDateTime,
  })
  .meta({ id: "AdminFeedback" });
export type AdminFeedback = z.infer<typeof AdminFeedback>;

export const AdminFeedbackList = z
  .object({ items: z.array(AdminFeedback) })
  .meta({ id: "AdminFeedbackList" });

export const ReportDecision = z
  .object({
    /** Dismiss it, take it down, or take it down and also warn or ban whoever posted it. */
    action: z.enum(["dismiss", "remove", "warn", "ban"]),
    /** For a warning or a ban. */
    rule: BanRule.optional(),
    /** For a ban. */
    days: BanDays.optional(),
    message: ToThem,
    reason: z.string().trim().min(3, "Say why, for the record").max(300),
  })
  .meta({ id: "ReportDecision" });
export type ReportDecision = z.infer<typeof ReportDecision>;

export const StaffAction = z
  .object({
    id: Snowflake,
    actor: UserSummary,
    /** Whose account it was about, when it was about one. */
    about: UserSummary.nullable(),
    action: z.string(),
    targetType: z.string(),
    targetId: z.string(),
    detail: z.record(z.string(), z.unknown()),
    reason: z.string().nullable(),
    createdAt: IsoDateTime,
  })
  .meta({ id: "StaffAction" });
export type StaffAction = z.infer<typeof StaffAction>;

export const StaffLog = z.object({ items: z.array(StaffAction) }).meta({ id: "StaffLog" });

// ── Realm's own music library ─────────────────────────────────────────────────────

/** Under what terms Realm may play a track admins add (shown as its credit). */
export const TrackLicence = z.enum(["own", "licensed", "cc0", "cc-by", "cc-by-sa"]);
export type TrackLicence = z.infer<typeof TrackLicence>;
export const TRACK_LICENCE_LABEL: Record<TrackLicence, string> = {
  own: "Realm's own",
  licensed: "Licensed to Realm",
  cc0: "CC0",
  "cc-by": "CC BY",
  "cc-by-sa": "CC BY-SA",
};

/**
 * A track an admin adds for everyone: an uploaded MP3 or M4A (or an MP4, whose sound plays),
 * with a cover picture, and the right to use it.
 */
export const AdminTrackBody = z.object({
  mediaId: Snowflake,
  coverMediaId: Snowflake.optional(),
  title: z.string().trim().min(1).max(120),
  artist: z.string().trim().min(1).max(120),
  licence: TrackLicence,
  /** Where the credit points (the artist's page), if anywhere. */
  creditUrl: z
    .url({ protocol: /^https$/ })
    .max(300)
    .optional(),
});
export type AdminTrackBody = z.infer<typeof AdminTrackBody>;

export const AdminTrack = z
  .object({
    sound: Sound,
    hidden: z.boolean(),
    addedBy: z.string().nullable(),
    createdAt: IsoDateTime,
  })
  .meta({ id: "AdminTrack" });
export type AdminTrack = z.infer<typeof AdminTrack>;
