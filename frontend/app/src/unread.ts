import type {
  Conversation,
  Message,
  MessagePreview,
  ReadState,
  SafetyLists,
} from "@realm/contracts";
import { useEffect, useState } from "react";
import { live } from "./live";
import { api } from "./server";

/**
 * What's unread in your conversations, for the Inbox and the badge on its tab: the newest message
 * in each, how far you've read, and which you've muted. Filled once when you sign in, then kept
 * fresh by the live connection; any screen can read it.
 */
interface State {
  me: string | null;
  conversations: Conversation[];
  reads: Record<string, string | null>;
  muted: Set<string>;
  loaded: boolean;
}

/**
 * An end-to-end encrypted chat as this device knows it. The server can't read those messages,
 * so it has no last message and no unread count for them: the device fills both in. Its ids are
 * this device's own ("e:12"), never the server's.
 */
export interface SecurePreview {
  lastMessage: MessagePreview | null;
  unread: number;
  /** How far you've read, as the same kind of id `lastMessage.id` is. */
  read: string | null;
}

let state: State = { me: null, conversations: [], reads: {}, muted: new Set(), loaded: false };
let secure: Record<string, SecurePreview> = {};
const listeners = new Set<() => void>();
const emit = () => {
  for (const fn of listeners) fn();
};

const timeOf = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

/**
 * Whether the device's last message in a chat is newer than the server's. A chat can hold both
 * kinds (plain messages and lines on the server, encrypted ones on the phone), so the newer one
 * by time wins. The two kinds of id are never compared with each other.
 */
function deviceIsNewer(c: Conversation, mine: SecurePreview | undefined): mine is SecurePreview {
  if (!mine?.lastMessage) return false;
  if (!c.lastMessage) return true;
  return timeOf(mine.lastMessage.createdAt) > timeOf(c.lastMessage.createdAt);
}

/** Lays what the device knows over what the server sent, for encrypted chats. */
function withSecure(next: State): State {
  const ids = next.conversations.filter((c) => deviceIsNewer(c, secure[c.id])).map((c) => c.id);
  if (ids.length === 0) return next;
  return {
    ...next,
    conversations: next.conversations.map((c) => {
      const mine = secure[c.id];
      return deviceIsNewer(c, mine)
        ? { ...c, lastMessage: mine.lastMessage, unread: mine.unread }
        : c;
    }),
    reads: {
      ...next.reads,
      ...Object.fromEntries(ids.map((id) => [id, secure[id]?.read ?? null])),
    },
  };
}

const set = (next: Partial<State>) => {
  state = withSecure({ ...state, ...next });
  emit();
};

/** The device's view of one encrypted chat changed (or all of them are gone, with `null`). */
export function setSecurePreview(channelId: string | null, preview?: SecurePreview) {
  if (channelId === null) secure = {};
  else if (preview) secure = { ...secure, [channelId]: preview };
  set({});
}

/** Whether snowflake `a` is older than `b`. */
export const olderId = (a: string, b: string) =>
  a.length === b.length ? a < b : a.length < b.length;

export function isUnread(c: Conversation, s: State = state): boolean {
  const last = c.lastMessage;
  if (!last || last.authorId === s.me) return false;
  const read = s.reads[c.id];
  return !read || olderId(read, last.id);
}

/** How many unread messages a conversation has (at least 1 when it's unread at all). */
export function unreadCount(c: Conversation, s: State = state): number {
  return isUnread(c, s) ? Math.max(1, c.unread) : 0;
}

export const isMuted = (channelId: string, s: State = state) => s.muted.has(channelId);

/** Load (or reload) everything: after signing in, and when a new conversation appears. */
export async function refreshUnread(me: string) {
  const [list, reads, safety] = await Promise.all([
    api<{ conversations: Conversation[] }>("/users/@me/channels"),
    api<{ readStates: ReadState[] }>("/users/@me/read-states"),
    api<SafetyLists>("/users/@me/safety").catch(() => null),
  ]);
  set({
    me,
    conversations: list.conversations,
    reads: Object.fromEntries(reads.readStates.map((r) => [r.channelId, r.lastReadMessageId])),
    muted: new Set(
      (safety?.mutes ?? []).filter((m) => m.targetType === "channel").map((m) => m.targetId),
    ),
    loaded: true,
  });
}

export function resetUnread() {
  state = { me: null, conversations: [], reads: {}, muted: new Set(), loaded: false };
  secure = {};
  emit();
}

/** You've read up to here (the chat screen says so as you read). */
export function markRead(channelId: string, messageId: string) {
  const now = state.reads[channelId];
  if (now && !olderId(now, messageId)) return;
  const c = state.conversations.find((x) => x.id === channelId);
  const caughtUp = !c?.lastMessage || !olderId(messageId, c.lastMessage.id);
  set({
    reads: { ...state.reads, [channelId]: messageId },
    conversations: caughtUp
      ? state.conversations.map((x) => (x.id === channelId ? { ...x, unread: 0 } : x))
      : state.conversations,
  });
}

export function setConversations(conversations: Conversation[]) {
  set({ conversations });
}

export function setMuted(channelId: string, on: boolean) {
  const muted = new Set(state.muted);
  if (on) muted.add(channelId);
  else muted.delete(channelId);
  set({ muted });
}

/** A message in one of your conversations: it becomes that conversation's newest, at the top. */
function onMessage(m: Message) {
  const c = state.conversations.find((x) => x.id === m.channelId);
  // A conversation that wasn't in the list yet (a new one, or one you'd closed): load it.
  if (!c) {
    if (state.me && m.author.id !== state.me) refreshUnread(state.me).catch(() => {});
    return;
  }
  const preview = {
    id: m.id,
    authorId: m.author.id,
    type: m.type,
    content: m.content.slice(0, 140),
    attachments: m.attachments.length,
    attachmentKind: m.attachments[0]?.kind ?? null,
    place: Boolean(m.place),
    createdAt: m.createdAt,
  };
  const fromThem = m.author.id !== state.me;
  set({
    conversations: state.conversations.map((x) =>
      x.id === c.id
        ? { ...x, lastMessage: preview, unread: fromThem ? Math.min(99, x.unread + 1) : x.unread }
        : x,
    ),
  });
  if (m.author.id === state.me) markRead(m.channelId, m.id);
}

live.on((type, data) => {
  if (!state.loaded) return;
  if (type === "MESSAGE_CREATE") onMessage(data as Message);
  if (type === "READ_STATE_UPDATE") {
    const r = data as ReadState;
    if (r.lastReadMessageId) markRead(r.channelId, r.lastReadMessageId);
  }
  // A new conversation, or one that changed (a request accepted): load the list again.
  if ((type === "CHANNEL_CREATE" || type === "CHANNEL_UPDATE") && state.me) {
    const c = data as { communityId?: string | null };
    if (!c.communityId) refreshUnread(state.me).catch(() => {});
  }
});

// Back online after a gap: catch up on whatever arrived meanwhile.
live.onStatus((status) => {
  if (status === "live" && state.loaded && state.me) refreshUnread(state.me).catch(() => {});
});

/** The whole picture, kept current. */
export function useUnreadState(): State {
  const [, rerender] = useState(0);
  useEffect(() => {
    const fn = () => rerender((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return state;
}

/**
 * How many conversations have something you haven't read, for the badge on the Inbox tab. Muted
 * ones and message requests don't count (requests wait quietly, as on Instagram).
 */
export function useUnreadCount(): number {
  const s = useUnreadState();
  return s.conversations.filter((c) => !c.request && isUnread(c, s) && !isMuted(c.id, s)).length;
}

/** How many message requests are waiting. */
export function useRequestCount(): number {
  const s = useUnreadState();
  return s.conversations.filter((c) => c.request).length;
}
