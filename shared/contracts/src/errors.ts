import { z } from "zod";

/**
 * Closed set of machine-readable error codes. Clients switch on `code`, never on `message`.
 * Adding a code is backwards compatible; renaming or removing one is not.
 */
export const ErrorCode = z.enum([
  "BAD_REQUEST",
  "VALIDATION_FAILED",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "MISSING_PERMISSION",
  "NOT_FOUND",
  "CONFLICT",
  "RATE_LIMITED",
  "PAYLOAD_TOO_LARGE",
  "INTERNAL",
  // auth
  "INVALID_CREDENTIALS",
  "PASSWORD_SIGN_IN_OFF",
  "EMAIL_TAKEN",
  "USERNAME_TAKEN",
  "USERNAME_RESERVED",
  "PASSWORD_TOO_WEAK",
  "PASSWORD_TOO_COMMON",
  "PASSWORD_BREACHED",
  "UNDER_AGE",
  "BIRTHDATE_INVALID",
  "AGE_REQUIREMENT",
  "EMAIL_NOT_VERIFIED",
  "INVALID_CODE",
  "CODE_EXPIRED",
  "TOKEN_INVALID",
  "TOKEN_OLD_EMAIL",
  "TOKEN_SUPERSEDED",
  "SESSION_EXPIRED",
  "ACCOUNT_SUSPENDED",
  /** Realm's staff pages need two-step sign-in switched on first. */
  "STAFF_TWO_STEP",
  /** The password was right; now the code from the authenticator app (or a backup code). */
  "MFA_REQUIRED",
  // social
  "BLOCKED",
  "DM_NOT_ALLOWED",
  "DM_REQUEST_PENDING",
  "UNSEND_EXPIRED",
  "AUTOMOD",
  "VIEW_USED",
  "FRIEND_REQUEST_NOT_ALLOWED",
  "ALREADY_MEMBER",
  "BANNED_FROM_COMMUNITY",
  "SLOWMODE",
  "COMMENTS_OFF",
  "CLIENT_OUTDATED",
  /** An encrypted chat lost a device it needs (a new phone): set it up again, then retry. */
  "GROUP_ENDED",
  /** They have no device set up for encrypted chats yet. */
  "NOT_SET_UP",
  // spaces
  "INVITE_EXPIRED",
  "INVITE_USED_UP",
  "INVITE_REVOKED",
  "OWNER_CANNOT_LEAVE",
  "AGE_RESTRICTED",
  "ROOM_NAME_TAKEN",
  "LIMIT_REACHED",
  "COMING_SOON",
  "THEME_INVALID",
  "THEME_NOT_OWNED",
  "PAYMENTS_NOT_SET_UP",
  // uploads, safety, services
  "UPLOAD_INVALID",
  "SLOW_DOWN",
  "SERVICE_UNAVAILABLE",
  "ALREADY_REPORTED",
  "PRIVATE_ACCOUNT",
  /** Realm's storage is full: no new photos or videos until there's room again. */
  "UPLOADS_PAUSED",
  // end-to-end encryption
  /** A device certificate or revocation wasn't signed by the account's current key. */
  "SIGNATURE_INVALID",
  /** This needs a device that one of your confirmed devices has approved. */
  "DEVICE_NOT_APPROVED",
  /** The encrypted chat moved on (someone changed keys first). Catch up, then try again. */
  "EPOCH_STALE",
  /** This chat is end-to-end encrypted: the server only takes ciphertext for it. */
  "ENCRYPTED_CHAT",
  /** Encryption is turned off in this one-to-one chat, so it takes no ciphertext right now. */
  "E2EE_OFF",
  /** The AI message helper can't answer right now (its AI service is down or not set up). */
  "HELPER_UNAVAILABLE",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ApiErrorBody = z
  .object({
    error: z.object({
      code: ErrorCode,
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
      requestId: z.string().optional(),
      retryAfter: z.number().optional(),
    }),
  })
  .meta({ id: "ApiError" });
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;
