import type { KeyValueStore } from "./kv";

export interface RateLimitRule {
  /** Bucket name, e.g. "auth:login:ip". */
  bucket: string;
  limit: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
}

/** Fixed-window counter. Cheap, predictable, and good enough at the edge of each route. */
export class RateLimiter {
  constructor(private readonly store: KeyValueStore) {}

  async hit(rule: RateLimitRule, key: string): Promise<RateLimitResult> {
    const { count, ttlSeconds } = await this.store.incr(
      `rl:${rule.bucket}:${key}`,
      rule.windowSeconds,
    );
    return {
      allowed: count <= rule.limit,
      limit: rule.limit,
      remaining: Math.max(0, rule.limit - count),
      resetSeconds: ttlSeconds,
    };
  }

  /**
   * The rule's state without counting this request: for limits that count only what succeeded
   * (accounts actually made), so a turned-down try never uses one up.
   */
  async peek(rule: RateLimitRule, key: string): Promise<RateLimitResult> {
    const count = Number(await this.store.get(`rl:${rule.bucket}:${key}`)) || 0;
    return {
      allowed: count < rule.limit,
      limit: rule.limit,
      remaining: Math.max(0, rule.limit - count),
      resetSeconds: rule.windowSeconds,
    };
  }

  async reset(rule: RateLimitRule, key: string): Promise<void> {
    await this.store.del(`rl:${rule.bucket}:${key}`);
  }
}

/** Route budgets in one place so they're easy to audit and tune. */
export const Limits = {
  global: { bucket: "global:ip", limit: 600, windowSeconds: 60 },
  /**
   * Sign-up. Only accounts actually made count toward `register`, so picking another password or
   * username never locks anyone out; `registerTry` counts every try, against scripts.
   */
  register: { bucket: "auth:register:ip", limit: 5, windowSeconds: 300 },
  registerTry: { bucket: "auth:register-try:ip", limit: 20, windowSeconds: 300 },
  loginIp: { bucket: "auth:login:ip", limit: 20, windowSeconds: 900 },
  loginAccount: { bucket: "auth:login:account", limit: 8, windowSeconds: 900 },
  /** One-time sign-in codes by email: few per account, a few more per address. */
  loginCodeAccount: { bucket: "auth:login-code:account", limit: 3, windowSeconds: 900 },
  loginCodeIp: { bucket: "auth:login-code:ip", limit: 10, windowSeconds: 3600 },
  /**
   * Wrong passwords across all of Realm: past this, someone is likely trying stolen password
   * lists (credential stuffing), and the owner gets an email. Nothing is blocked by it.
   */
  loginFailuresAll: { bucket: "auth:login:fail:all", limit: 100, windowSeconds: 600 },
  verify: { bucket: "auth:verify:user", limit: 10, windowSeconds: 900 },
  /** Password (and code) checks before deleting, taking a break or changing two-step sign-in. */
  accountConfirm: { bucket: "account:confirm:user", limit: 10, windowSeconds: 900 },
  /** Emailed codes that confirm deleting an account and the like. */
  confirmCode: { bucket: "account:confirm-code:user", limit: 3, windowSeconds: 900 },
  /** A copy of your data is heavy to build: a few a day. */
  dataExport: { bucket: "account:export:user", limit: 3, windowSeconds: 86400 },
  resend: { bucket: "auth:resend:user", limit: 3, windowSeconds: 900 },
  forgotIp: { bucket: "auth:forgot:ip", limit: 5, windowSeconds: 3600 },
  forgotEmail: { bucket: "auth:forgot:email", limit: 3, windowSeconds: 3600 },
  /** Reset links are long random tokens (nothing to guess), so this only stops floods. */
  reset: { bucket: "auth:reset:ip", limit: 20, windowSeconds: 300 },
  gatewayTicket: { bucket: "gateway:ticket:user", limit: 30, windowSeconds: 60 },
  /** End-to-end encryption: new devices, KeyPackage uploads, and claims (claims use up others'). */
  e2eeDevice: { bucket: "e2ee:device:user", limit: 10, windowSeconds: 3600 },
  e2eeUpload: { bucket: "e2ee:upload:device", limit: 20, windowSeconds: 3600 },
  e2eeClaim: { bucket: "e2ee:claim:user", limit: 60, windowSeconds: 3600 },
  /** Encrypted chats: starting one, sending, key changes, and proven reports. */
  e2eeOpen: { bucket: "e2ee:open:user", limit: 30, windowSeconds: 3600 },
  e2eeSend: { bucket: "e2ee:send:device", limit: 120, windowSeconds: 60 },
  e2eeCommit: { bucket: "e2ee:commit:device", limit: 60, windowSeconds: 3600 },
  e2eeReport: { bucket: "e2ee:report:user", limit: 20, windowSeconds: 3600 },
  /** Turning encryption on or off in a chat: each change puts a line in it, so not too often. */
  e2eeSwitch: { bucket: "e2ee:switch:user", limit: 20, windowSeconds: 3600 },
  ageCheck: { bucket: "auth:age:ip", limit: 20, windowSeconds: 3600 },
  usernameCheck: { bucket: "auth:username:ip", limit: 120, windowSeconds: 60 },
  // Spaces: generous for a friend group, tight against scripts.
  spaceCreate: { bucket: "space:create:user", limit: 10, windowSeconds: 3600 },
  roomCreate: { bucket: "space:room:user", limit: 30, windowSeconds: 3600 },
  inviteCreate: { bucket: "space:invite:user", limit: 30, windowSeconds: 3600 },
  inviteAccept: { bucket: "space:join:user", limit: 30, windowSeconds: 3600 },
  invitePreview: { bucket: "space:invite-preview:ip", limit: 120, windowSeconds: 60 },
  messageSend: { bucket: "chat:send:user", limit: 30, windowSeconds: 30 },
  messageEdit: { bucket: "chat:edit:user", limit: 30, windowSeconds: 60 },
  /** Bursts: a person typing fast never hits this; a script does. */
  messageFlood: { bucket: "chat:flood:user", limit: 8, windowSeconds: 10 },
  /** Links from accounts under a day old or unverified: a few at a time. */
  newAccountLinks: { bucket: "chat:links:new", limit: 3, windowSeconds: 600 },
  upload: { bucket: "media:upload:user", limit: 60, windowSeconds: 3600 },
  report: { bucket: "safety:report:user", limit: 20, windowSeconds: 3600 },
  /** Feedback from Settings: 20 a day. */
  feedback: { bucket: "safety:feedback:user", limit: 20, windowSeconds: 86_400 },
  modAction: { bucket: "safety:mod:user", limit: 60, windowSeconds: 600 },
  voiceJoin: { bucket: "voice:join:user", limit: 30, windowSeconds: 600 },
  pushToken: { bucket: "push:token:user", limit: 20, windowSeconds: 3600 },
  /** New conversations: plenty for a person, too few for cold-message spam. */
  dmOpen: { bucket: "dm:open:user", limit: 20, windowSeconds: 3600 },
  dmChange: { bucket: "dm:change:user", limit: 60, windowSeconds: 600 },
  react: { bucket: "chat:react:user", limit: 60, windowSeconds: 60 },
  // Posts and Clips: a busy evening of posting is fine, a bot's flood isn't.
  postCreate: { bucket: "post:create:user", limit: 30, windowSeconds: 3600 },
  commentCreate: { bucket: "post:comment:user", limit: 30, windowSeconds: 300 },
  follow: { bucket: "social:follow:user", limit: 120, windowSeconds: 3600 },
  search: { bucket: "social:search:key", limit: 60, windowSeconds: 60 },
  // Themes: saving drafts while designing is frequent; reviews and adding themes less so.
  themeSave: { bucket: "theme:save:user", limit: 60, windowSeconds: 3600 },
  themeReview: { bucket: "theme:review:user", limit: 20, windowSeconds: 3600 },
  themeGet: { bucket: "theme:get:user", limit: 120, windowSeconds: 3600 },
  themeStore: { bucket: "theme:store:key", limit: 120, windowSeconds: 60 },
  // Music: searching the free library asks Openverse, which allows few requests.
  soundSearch: { bucket: "music:search:user", limit: 30, windowSeconds: 60 },
  /** Place search asks a free OpenStreetMap service that asks for fair use. */
  placeSearch: { bucket: "places:search:user", limit: 40, windowSeconds: 60 },
  /** The little help chat in settings. */
  helpAsk: { bucket: "help:ask:user", limit: 30, windowSeconds: 300 },
  /** The AI message helper: 20 answers a day; only answers that came back are counted. */
  helperWrite: { bucket: "helper:write:user", limit: 20, windowSeconds: 86_400 },
  /** ...and no more than a few at once, so the AI service isn't hammered. */
  helperBurst: { bucket: "helper:burst:user", limit: 6, windowSeconds: 60 },
  /** Reports on the helper's answers: 20 a day. */
  helperReport: { bucket: "helper:report:user", limit: 20, windowSeconds: 86_400 },
  /** Sharing your own songs, and reporting someone's. */
  songUpload: { bucket: "music:song:user", limit: 10, windowSeconds: 86_400 },
  songReport: { bucket: "music:report:user", limit: 20, windowSeconds: 3600 },
  /** Saying what's playing (each play, pause and skip), and looking at what friends play. */
  listenNow: { bucket: "music:now:user", limit: 90, windowSeconds: 60 },
  storyCreate: { bucket: "story:create:user", limit: 30, windowSeconds: 3600 },
  // Asking to be verified: a few tries a day; staff actions: steady work, not a script.
  /** Appeals against a ban. */
  appeal: { bucket: "appeal:ip", limit: 10, windowSeconds: 3600 },
  verifyRequest: { bucket: "verify:request:user", limit: 3, windowSeconds: 86400 },
  staffAction: { bucket: "staff:action:user", limit: 120, windowSeconds: 600 },
} satisfies Record<string, RateLimitRule>;
