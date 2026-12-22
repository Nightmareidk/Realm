import { z } from "zod";
import { Snowflake } from "../ids";
import { Limits } from "../limits";
import { IsoDateTime } from "./common";
import { PermissionBits } from "./communities";
import { ThemeAccent, UserSummary } from "./users";

export const ChannelType = z.enum([
  "text",
  "board",
  "announcement",
  "category",
  "voice",
  "dm",
  "group_dm",
]);
export type ChannelType = z.infer<typeof ChannelType>;

export const Encryption = z.enum(["none", "mls"]);
export type Encryption = z.infer<typeof Encryption>;

export const PermissionOverwrite = z
  .object({
    targetType: z.enum(["role", "member"]),
    targetId: Snowflake,
    allow: PermissionBits,
    deny: PermissionBits,
  })
  .meta({ id: "PermissionOverwrite" });
export type PermissionOverwrite = z.infer<typeof PermissionOverwrite>;

export const Channel = z
  .object({
    id: Snowflake,
    type: ChannelType,
    communityId: Snowflake.nullable(),
    parentId: Snowflake.nullable(),
    name: z.string().nullable(),
    topic: z.string().nullable(),
    position: z.number().int(),
    isNsfw: z.boolean(),
    slowmodeSeconds: z.number().int(),
    /** An announcement room: everyone reads; only people who can manage messages post. */
    announce: z.boolean(),
    lastMessageId: Snowflake.nullable(),
    overwrites: z.array(PermissionOverwrite),
    /** DMs and group DMs only. */
    recipients: z.array(UserSummary).optional(),
    ownerId: Snowflake.nullable(),
    iconUrl: z.url().nullable(),
    /** `none` = readable by Realm's servers. `mls` = end-to-end encrypted (Phase 2). */
    encryption: Encryption,
    createdAt: IsoDateTime,
  })
  .meta({ id: "Channel" });
export type Channel = z.infer<typeof Channel>;

export const ChannelName = z
  .string()
  .trim()
  .min(Limits.channelName.min)
  .max(Limits.channelName.max);

export const CreateChannelBody = z.object({
  type: z.enum(["text", "board", "announcement", "category"]),
  name: ChannelName,
  topic: z.string().trim().max(Limits.channelTopic.max).optional(),
  parentId: Snowflake.nullable().optional(),
  isNsfw: z.boolean().optional(),
});
export type CreateChannelBody = z.infer<typeof CreateChannelBody>;

export const UpdateChannelBody = z
  .object({
    name: ChannelName,
    topic: z.string().trim().max(Limits.channelTopic.max).nullable(),
    parentId: Snowflake.nullable(),
    isNsfw: z.boolean(),
    slowmodeSeconds: z.number().int().min(0).max(21_600),
  })
  .partial();

/** Start a conversation: one person is a DM (reused if you already have one); more is a group. */
export const OpenDmBody = z.object({
  recipientIds: z
    .array(Snowflake)
    .min(1)
    .max(Limits.groupDmRecipients.max - 1),
  /** A group's name (optional; unnamed groups read as their members). */
  name: z.string().trim().min(1).max(100).optional(),
});
export type OpenDmBody = z.infer<typeof OpenDmBody>;

/**
 * How long messages can last in a chat with disappearing messages on, in seconds. The time starts
 * when a message is sent.
 */
export const DISAPPEAR_AFTER = [300, 3600, 86_400, 604_800, 2_592_000] as const;

/** "24 hours", for a disappearing-messages time. */
export function disappearLabel(seconds: number): string {
  const [n, unit] =
    seconds >= 86_400 && seconds !== 86_400
      ? [Math.round(seconds / 86_400), "day"]
      : seconds >= 3600
        ? [Math.round(seconds / 3600), "hour"]
        : [Math.round(seconds / 60), "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/**
 * Rename a group (null clears it), pin or unpin a conversation in your own list, or set its
 * colour for everyone in it (null goes back to automatic).
 */
export const UpdateConversationBody = z
  .object({
    name: z.string().trim().min(1).max(100).nullable(),
    pinned: z.boolean(),
    colour: ThemeAccent.nullable(),
    /** Disappearing messages, for everyone in it: how long new messages last (null: off). */
    disappearAfter: z
      .number()
      .refine((n) => (DISAPPEAR_AFTER as readonly number[]).includes(n), "Pick one of the times.")
      .nullable(),
  })
  .partial();
export type UpdateConversationBody = z.infer<typeof UpdateConversationBody>;

/** The last thing said in a conversation, for the inbox. */
export const MessagePreview = z
  .object({
    id: Snowflake,
    authorId: Snowflake,
    type: z.string(),
    /** The first 140 characters; empty when it's only files or a place. */
    content: z.string(),
    attachments: z.number().int(),
    /** What the first file is, for "Photo", "Voice message" and so on. */
    attachmentKind: z.enum(["image", "video", "audio", "file"]).nullable(),
    place: z.boolean(),
    createdAt: IsoDateTime,
  })
  .meta({ id: "MessagePreview" });
export type MessagePreview = z.infer<typeof MessagePreview>;

/**
 * A DM or group chat as one of its members sees it: the others in it, the last message, whether
 * you pinned it, and how far the others have read (only between people who both share read
 * receipts).
 */
export const Conversation = Channel.extend({
  recipients: z.array(UserSummary),
  lastMessage: MessagePreview.nullable(),
  pinned: z.boolean(),
  seen: z.array(z.object({ userId: Snowflake, messageId: Snowflake })),
  /** A message request to you: it sits in Requests until you accept it or reply. */
  request: z.boolean(),
  /** You started it and they haven't accepted yet (a DM only). */
  awaiting: z.boolean(),
  /** Messages from others you haven't read yet (counted up to 99). */
  unread: z.number().int(),
  /** Its colour, chosen by anyone in it; null picks one from its id. */
  colour: ThemeAccent.nullable(),
  /** Disappearing messages: how many seconds new messages last; null when off. */
  disappearAfter: z.number().int().nullable(),
  /**
   * End-to-end encryption in this one-to-one chat: who turned it on (null when it's off). It's
   * for both people, and either of them can turn it off again.
   */
  encryptedBy: Snowflake.nullable(),
  /** When encryption was last turned on or off (null if it never was). */
  encryptionChangedAt: IsoDateTime.nullable(),
}).meta({ id: "Conversation" });
export type Conversation = z.infer<typeof Conversation>;

export const ReadState = z
  .object({
    channelId: Snowflake,
    lastReadMessageId: Snowflake.nullable(),
    mentionCount: z.number().int(),
  })
  .meta({ id: "ReadState" });
export type ReadState = z.infer<typeof ReadState>;
