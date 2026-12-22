import {
  type Conversation,
  canStillEdit,
  MESSAGE_UNSEND_WINDOW_MS,
  type Message,
  type MessagePage,
  type OpenedPhoto,
} from "@realm/contracts";
import { E2eeNotice, E2eeRequestError, newMessageId } from "@realm/e2ee";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Image, type ImageSource } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  type TextInputKeyPressEventData,
  View,
} from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { chatAccent } from "@/chat/colour";
import { canDisappear, DisappearPill, SwipeUp, useDisappearing } from "@/chat/disappearing";
import { bodyOf, MessageRow, QUICK_REACTIONS, timeOf } from "@/chat/message-row";
import { PhotoSend } from "@/chat/photo-send";
import { PhotoViewer } from "@/chat/photo-viewer";
import {
  asMessage,
  deviceId,
  dropExpired,
  e2ee,
  isDeviceMessage,
  seqOf,
  syncE2ee,
  useE2eeStatus,
} from "@/e2ee";
import { acceptEncryption, acknowledged, rejoinEncryption, setEncryption } from "@/e2ee/open-dm";
import { Icon } from "@/icon";
import { leave } from "@/leave";
import { live, useLiveEvent, useLiveStatus } from "@/live";
import { usePresence } from "@/presence";
import { ApiError, api, mediaSource, upload } from "@/server";
import { useSession } from "@/session";
import { useSheet } from "@/sheet";
import { shrinkPhoto } from "@/shrink";
import { Avatar } from "@/social/avatar";
import { useSafety } from "@/social/safety";
import { AppScreen, Loading, TopBar } from "@/social/screen";
import { Verified } from "@/social/verified";
import { type NativeTheme, THEME_ORDER, themes, useStyles, useTheme } from "@/theme";
import { Pill } from "@/ui";
import { markRead, olderId, refreshUnread } from "@/unread";

/** What to tell someone when something didn't work: the reason if there is one in plain words. */
const said = (err: unknown, otherwise: string) =>
  err instanceof ApiError || err instanceof E2eeRequestError || err instanceof E2eeNotice
    ? err.message
    : otherwise;

/** Why an encrypted chat can't be used on this device right now, in plain words. */
const SECURE_WAIT: Record<string, string> = {
  starting: "Getting this device ready for encrypted chats…",
  none: "This chat is end-to-end encrypted. You can write once you're back online.",
  off: "Encrypted chats are switched off on this server.",
  "needs-approval": "This chat is end-to-end encrypted, and this phone isn't set up for it yet.",
  unavailable: "This chat is end-to-end encrypted, and this phone isn't set up for it yet.",
};

/** A short id for an outgoing message, so its echo can be matched. */
const nonce = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

/** How long "typing…" shows after the last signal (the gateway sends one every few seconds). */
const TYPING_MS = 8_000;
/** Without the live connection, look for new messages this often. */
const FALLBACK_MS = 10_000;
/** Photos in one message, at most. */
const MAX_PHOTOS = 4;
/** The message box grows with what you write, up to this tall, then scrolls. */
const INPUT_MIN = 46;
const INPUT_MAX = 150;
/** With a keyboard (the website, the browser preview): Enter sends, Shift+Enter starts a line. */
const ENTER_SENDS = Platform.OS === "web";

type Photo = { uri: string; width: number; height: number; mimeType?: string | null };

/** A message on its way: shown at once, then swapped for the real one when it arrives. */
interface Outgoing {
  nonce: string;
  content: string;
  replyTo: Message | null;
  photos: Photo[];
  /** View once (1) or allow one replay (2); left out, the photos stay in the chat. */
  viewLimit?: 1 | 2;
  state: "sending" | "failed";
  error?: string;
  /** Sent encrypted (kept on the phones only); otherwise it goes to the server as usual. */
  secure?: boolean;
}

/** When a message was sent, as a number (0 if it can't be read). */
const whenSent = (m: Message) => Date.parse(m.createdAt) || 0;

/**
 * Newest first, by time. A chat can mix plain messages from the server with encrypted ones from
 * this phone, and their ids can't be compared with each other, so time decides.
 */
function newestFirst(list: Message[]): Message[] {
  return list
    .map((m, i) => ({ m, i, at: whenSent(m) }))
    .sort((a, b) => b.at - a.at || a.i - b.i)
    .map((x) => x.m);
}

type Row = { kind: "message"; m: Message } | { kind: "outgoing"; o: Outgoing };

/**
 * A conversation or a Space room, newest at the bottom.
 *
 * - **Sending:** messages show at once, as "Sending", or "Not sent, tap to try again" with the
 *   reason. Photos can go along (made smaller first).
 * - **On a message:** pull it right to reply, double-tap for a heart, long-press to react, copy,
 *   edit (15 minutes), delete or report.
 * - **Live:** messages and "typing…" arrive over the live connection, checked every few seconds
 *   while it's down. Reading marks the chat read, and in a DM, "Seen" shows under your last
 *   message once they've read it.
 */
export default function Chat() {
  const { t } = useTheme();
  const s = useStyles(make);
  const {
    id,
    title,
    kind,
    readOnly,
    secure: secureParam,
  } = useLocalSearchParams<{
    id: string;
    title?: string;
    kind?: string;
    /** An announcement room you can read but not post in. */
    readOnly?: string;
    /**
     * "1": one of the older separate encrypted chats (Realm 0.1.7 and before). Its messages live on
     * this device only. Newer chats say whether encryption is on themselves.
     */
    secure?: string;
  }>();
  const insets = useSafeAreaInsets();
  const { session } = useSession();
  const me = session.status === "signedIn" ? session.user : null;
  const meId = me?.id ?? null;
  // Opened from a link that didn't say (a notification, an old link): it's a conversation unless
  // it says it's a Space room, and the conversation's own type settles it once it has loaded.
  const knownDm = kind === "dm" || kind === "group_dm";
  /** This conversation as the list sees it: a request to you, or yours waiting to be accepted. */
  const [conv, setConv] = useState<Conversation | null>(null);
  const isDm = knownDm || conv?.type === "dm" || conv?.type === "group_dm";
  /** One of the older separate encrypted chats: everything in it is on this device. */
  const legacy = secureParam === "1" || conv?.encryption === "mls";
  /** Encryption is on in this one-to-one chat, for both people. */
  const encryptedBy = conv?.encryptedBy ?? null;
  const encryptionChangedAt = conv?.encryptionChangedAt ?? null;
  /** New messages here are encrypted (sent through the phones' keys, never kept by the server). */
  const secure = legacy || encryptedBy !== null;
  /**
   * A conversation whose own settings haven't loaded yet: until they have, it isn't known whether
   * it's encrypted, so nothing that tells the server things (typing, read) is sent. A Space room
   * opened from a link that didn't say so has no conversation at all, and isn't kept waiting.
   */
  const [notAConversation, setNotAConversation] = useState(false);
  const convPending = (!kind || knownDm) && conv === null && !notAConversation;
  const secureStatus = useE2eeStatus();
  const secureReady = secureStatus === "ready";
  const theme = useTheme();
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [saving, setSaving] = useState(false);
  const [typing, setTyping] = useState<Record<string, number>>({});
  /** How far the others in a conversation have read, by person (server ids). */
  const [seenBy, setSeenBy] = useState<Record<string, string>>({});
  /** How far the other person has read the encrypted messages, by person (device ids). */
  const [seenDevice, setSeenDevice] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  // Now Playing gives a conversation its own colour when someone in it picked one. Without a pick,
  // the older colours give each chat one from its id; the newer colour sets (Afterglow and the
  // rest) keep yours, with its fade on your bubbles. Other looks use yours.
  const olderColours =
    theme.choice.kind === "theme" || (THEME_ORDER as string[]).includes(theme.paletteId);
  const own =
    t.style.chatColours && isDm && id
      ? conv?.colour
        ? themes[conv.colour]
        : olderColours
          ? chatColour(id)
          : null
      : null;
  const accent = own?.accent ?? theme.accent;
  const onAccent = own?.onAccent ?? theme.onAccent;
  const accent2 = !own && t.colors.gradient ? t.colors.accent2 : undefined;
  const [inputHeight, setInputHeight] = useState(INPUT_MIN);
  /** Photos picked, waiting in the big preview. */
  const [preview, setPreview] = useState<Photo[] | null>(null);
  /** A photo open full screen. */
  const [viewer, setViewer] = useState<{
    photos: ImageSource[];
    start: number;
    seconds?: number;
    note?: string;
  } | null>(null);
  const router = useRouter();
  const focused = useRef(true);
  const input = useRef<TextInput>(null);
  const status = useLiveStatus();
  const sheet = useSheet();
  const safety = useSafety();
  /** The list is resting on its newest message, so a swipe up means the timer, not scrolling. */
  const atNewest = useSharedValue(true);
  const setTimer = useDisappearing(conv, setConv);
  /** How long a new message lasts here, for one sent in an encrypted chat (the phones do it). */
  const lasts = conv?.disappearAfter ?? null;

  /**
   * The chat as one list: plain messages and lines from the server, and encrypted messages saved
   * on this phone (the server never keeps those). Encrypted ones stay after encryption is turned
   * off, on the phones that have them.
   */
  const load = useCallback(async () => {
    let server: Message[] = [];
    let failed: string | null = null;
    // The older separate encrypted chats have nothing on the server.
    if (!legacy) {
      try {
        server = (await api<MessagePage>(`/channels/${id}/messages?limit=50`)).messages;
      } catch (err) {
        failed = err instanceof ApiError ? err.message : "Couldn't load this chat.";
      }
    }
    // (Depending on `secureReady` fills the chat in the moment this device finishes setting up.)
    const client = secureReady ? e2ee.client : null;
    const chat = client ? await client.chat(id).catch(() => null) : null;
    if (!focused.current) return;
    const all = chat?.messages ?? [];
    const people = new Map((conv?.recipients ?? []).map((r) => [r.id, r]));
    if (me) people.set(me.id, me);
    const device = chat
      ? all.filter((m) => !m.deleted && !m.status).map((m) => asMessage(m, chat, people, meId))
      : [];
    setMessages((list) =>
      newestFirst([
        // Couldn't reach the server: keep what was already shown from it.
        ...(failed ? (list ?? []).filter((m) => !isDeviceMessage(m)) : server),
        ...device,
      ]),
    );
    setProblem(failed);
    if (!chat) return;
    // Yours that are on their way, or didn't go: kept across restarts, so they can be retried.
    // Plain ones on their way stay as they are.
    const saved = new Set(all.map((m) => m.id));
    const waiting: Outgoing[] = all
      .filter((m) => m.status)
      .map((m) => ({
        nonce: m.id,
        content: m.text,
        replyTo: null,
        photos: [],
        secure: true,
        state: m.status === "failed" ? ("failed" as const) : ("sending" as const),
      }));
    setOutgoing((list) => [...list.filter((o) => !(o.secure && saved.has(o.nonce))), ...waiting]);
    setSeenDevice(
      Object.fromEntries(
        Object.entries(chat.seen).flatMap(([userId, messageId]) => {
          const seq = all.find((m) => m.id === messageId)?.seq;
          return userId !== meId && seq ? [[userId, deviceId(seq)]] : [];
        }),
      ),
    );
  }, [id, legacy, secureReady, conv?.recipients, meId, me]);

  // In an encrypted DM: whether the other person's security code changed and hasn't been
  // accepted yet. Checked on opening the chat, on coming back to it, and when it happens.
  const them = conv?.type === "dm" ? (conv.recipients.find((r) => r.id !== meId) ?? null) : null;
  const themId = them?.id ?? null;
  const [codeChanged, setCodeChanged] = useState(false);
  useFocusEffect(
    useCallback(() => {
      if (!secure || !secureReady || !themId) return;
      const check = () => {
        e2ee.client
          ?.keyChanged(themId)
          .then(setCodeChanged)
          .catch(() => {});
      };
      check();
      return e2ee.onKeyChange((userId) => {
        if (userId === themId) check();
      });
    }, [secure, secureReady, themId]),
  );

  // Whether this phone already said OK to encryption being turned on here (by the other person).
  // null: not known yet, or encryption is off.
  const [acked, setAcked] = useState<boolean | null>(null);
  useEffect(() => {
    if (!encryptedBy) {
      setAcked(null);
      return;
    }
    let current = true;
    acknowledged({ id, encryptionChangedAt })
      .then((yes) => {
        if (current) setAcked(yes);
      })
      .catch(() => {
        if (current) setAcked(false);
      });
    return () => {
      current = false;
    };
  }, [id, encryptedBy, encryptionChangedAt]);

  // A new phone isn't in the chat's encrypted group yet: opening the chat lets it in.
  useEffect(() => {
    if (!secure || !secureReady || !themId) return;
    const client = e2ee.client;
    if (!client) return;
    if (legacy) {
      client
        .isIn(id)
        .then((inIt) => (inIt ? null : client.openDm(themId)))
        .catch(() => {
          // Sending says what's wrong, in words, if it still is.
        });
      return;
    }
    // One chat: quietly, when you turned it on yourself or already said OK on this phone.
    // Otherwise the bar asks first.
    if (!conv || (encryptedBy !== meId && acked !== true)) return;
    rejoinEncryption(conv).catch(() => {
      // Sending says what's wrong, in words, if it still is.
    });
  }, [secure, secureReady, themId, id, legacy, conv, encryptedBy, meId, acked]);

  // Encrypted messages here changed on this device (one arrived, or one of yours went out). Also
  // after encryption is turned off: what's saved here still shows.
  useEffect(
    () =>
      e2ee.onChat((channelId) => {
        if (channelId === id) load();
      }),
    [id, load],
  );

  // In a conversation: where the others have read up to ("Seen"), and whether it's a request.
  const loadConv = useCallback(() => {
    if (kind && !knownDm) return;
    api<Conversation>(`/users/@me/channels/${id}`)
      .then((c) => {
        setConv(c);
        // "Seen" for plain messages. For encrypted ones it travels inside the chat instead.
        setSeenBy(Object.fromEntries(c.seen.map((x) => [x.userId, x.messageId])));
      })
      .catch((err) => {
        // Not one of your conversations (a Space room): nothing to wait for. Anything else
        // (offline) is tried again on the next look.
        if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
          setNotAConversation(true);
        }
      });
  }, [id, kind, knownDm]);
  // (Coming back from the chat's settings too.)
  useFocusEffect(loadConv);
  // Accepted (by them, or by you elsewhere), or encryption turned on or off.
  useLiveEvent("CHANNEL_UPDATE", (c) => {
    if (c.id === id) loadConv();
  });

  // Load on open and whenever the live line comes back (to fill the gap); without it, check often.
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      load();
      // Encrypted: fetching what's waiting is what brings new messages in (then `load` runs).
      if (secure) syncE2ee();
      const check = () => {
        if (!legacy) load();
        if (secure) void syncE2ee();
      };
      const t = status === "live" ? null : setInterval(check, FALLBACK_MS);
      return () => {
        focused.current = false;
        if (t) clearInterval(t);
      };
    }, [load, status, secure, legacy]),
  );

  // Disappearing messages leave the screen when their time is up (the server deletes its copy).
  const anyGoing = messages?.some((m) => m.expiresAt) ?? false;
  useEffect(() => {
    if (!anyGoing) return;
    const drop = () => {
      const now = Date.now();
      const gone = (m: Message) => Boolean(m.expiresAt && Date.parse(m.expiresAt) <= now);
      setMessages((list) => (list?.some(gone) ? list.filter((m) => !gone(m)) : list));
      // Encrypted ones are taken off this phone too (nothing happens when there are none).
      dropExpired();
    };
    drop();
    const t = setInterval(drop, 5_000);
    return () => clearInterval(t);
  }, [anyGoing]);

  /** Put a message in its place: newest first (by time), its outgoing copy taken away. */
  const upsert = useCallback((m: Message) => {
    setMessages((list) => {
      const rest = (list ?? []).filter((x) => x.id !== m.id);
      const at = rest.findIndex((x) => whenSent(x) < whenSent(m));
      return at === -1 ? [...rest, m] : [...rest.slice(0, at), m, ...rest.slice(at)];
    });
    if (m.nonce) setOutgoing((all) => all.filter((o) => o.nonce !== m.nonce));
  }, []);

  /** Change one reaction on a message, from you or (live) from someone else. */
  const adjust = useCallback((messageId: string, emoji: string, on: boolean, byMe: boolean) => {
    setMessages(
      (list) =>
        list?.map((m) => {
          if (m.id !== messageId) return m;
          const r = m.reactions.find((x) => x.emoji === emoji);
          // My own reaction comes back live too: count it once.
          if (byMe && r && r.me === on) return m;
          if (!r && !on) return m;
          const reactions = r
            ? m.reactions
                .map((x) =>
                  x.emoji === emoji
                    ? { ...x, count: x.count + (on ? 1 : -1), me: byMe ? on : x.me }
                    : x,
                )
                .filter((x) => x.count > 0)
            : [...m.reactions, { emoji, count: 1, me: byMe }];
          return { ...m, reactions };
        }) ?? list,
    );
  }, []);

  useLiveEvent("MESSAGE_CREATE", (m) => {
    if (m.channelId !== id) return;
    upsert(m);
    setTyping(({ [m.author.id]: _, ...rest }) => rest);
  });
  useLiveEvent("MESSAGE_UPDATE", (m) => {
    if (m.channelId === id)
      setMessages((list) => list?.map((x) => (x.id === m.id ? m : x)) ?? list);
  });
  useLiveEvent("MESSAGE_DELETE", (d) => {
    if (d.channelId === id) setMessages((list) => list?.filter((x) => x.id !== d.id) ?? list);
  });
  useLiveEvent("MESSAGE_REACTION_ADD", (d) => {
    if (d.channelId === id) adjust(d.messageId, d.emoji, true, d.userId === meId);
  });
  useLiveEvent("MESSAGE_REACTION_REMOVE", (d) => {
    if (d.channelId === id) adjust(d.messageId, d.emoji, false, d.userId === meId);
  });
  useLiveEvent("MESSAGE_ACK", (d) => {
    if (d.channelId === id && d.userId !== meId) {
      setSeenBy((all) => ({ ...all, [d.userId]: d.messageId }));
    }
  });
  useLiveEvent("TYPING_START", (d) => {
    if (d.channelId !== id || d.userId === meId) return;
    setTyping((t) => ({ ...t, [d.userId]: Date.now() + TYPING_MS }));
  });

  // Typing markers fade on their own once nobody's been typing for a while.
  const anyTyping = Object.keys(typing).length > 0;
  useEffect(() => {
    if (!anyTyping) return;
    const t = setInterval(() => {
      const now = Date.now();
      setTyping((all) => {
        const left = Object.fromEntries(Object.entries(all).filter(([, until]) => until > now));
        return Object.keys(left).length === Object.keys(all).length ? all : left;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [anyTyping]);

  // Reading the newest message marks the chat read (here, in the Inbox, and for "Seen"). The
  // server is only ever told about its own messages; encrypted ones are marked on the phones.
  const newestServer = messages?.find((m) => !isDeviceMessage(m))?.id;
  const newestDevice = messages?.find(isDeviceMessage);
  /** The sender's own id for the newest encrypted message, and who sent it. */
  const newestSecureId = newestDevice?.nonce ?? null;
  const newestAuthor = newestDevice?.author.id ?? null;
  /** A message request to you (true), an ordinary chat (false), or not loaded yet (null). */
  const isRequest = conv ? conv.request : null;
  useEffect(() => {
    if (!newestServer || !focused.current || legacy || convPending) return;
    markRead(id, newestServer);
    api(`/channels/${id}/ack`, { body: { messageId: newestServer } }).catch(() => {});
  }, [id, newestServer, legacy, convPending]);
  useEffect(() => {
    if (!newestSecureId || !focused.current) return;
    // "Seen" goes to them inside the chat. It stays on this device instead while this is a
    // message request (they aren't told until you accept), or with read receipts off. Until
    // the conversation has loaded it isn't known which, so nothing is said yet.
    if (isRequest !== null && newestAuthor !== meId) {
      const tell = e2ee.shareSeen && !isRequest;
      e2ee.client?.markSeen(id, newestSecureId, tell).catch(() => {});
    }
  }, [id, newestSecureId, newestAuthor, meId, isRequest]);

  /** Send (or send again) one outgoing message: photos first, then the message itself. */
  const deliver = useCallback(
    async (o: Outgoing) => {
      setOutgoing((all) => [
        ...all.filter((x) => x.nonce !== o.nonce),
        { ...o, state: "sending", error: undefined },
      ]);
      if (o.secure) {
        try {
          const client = e2ee.client;
          if (!client) throw new E2eeNotice("not-ready", SECURE_WAIT[secureStatus] ?? "");
          // Only an encrypted message can be answered inside the encrypted chat.
          const quoted =
            o.replyTo && isDeviceMessage(o.replyTo) ? (o.replyTo.nonce ?? undefined) : undefined;
          // The same id on a retry, so they never see it twice.
          await client.sendText(id, o.content, quoted, o.nonce, lasts);
        } catch (err) {
          // Turned off a moment ago (by the other person, say): fetch the chat again so the
          // message box goes back to normal, and say so.
          const turnedOff = err instanceof E2eeRequestError && err.code === "E2EE_OFF";
          if (turnedOff) loadConv();
          setOutgoing((all) =>
            all.map((x) =>
              x.nonce === o.nonce
                ? {
                    ...x,
                    state: "failed",
                    error: turnedOff
                      ? "Encryption was turned off in this chat."
                      : said(err, "Something went wrong."),
                  }
                : x,
            ),
          );
        }
        return;
      }
      try {
        const attachmentIds: string[] = [];
        for (const p of o.photos) {
          const small = await shrinkPhoto(p);
          attachmentIds.push(
            await upload({ uri: small.uri, kind: "image", mimeType: small.mimeType }),
          );
        }
        const made = await api<Message>(`/channels/${id}/messages`, {
          body: {
            content: o.content,
            nonce: o.nonce,
            attachmentIds,
            ...(o.viewLimit ? { viewLimit: o.viewLimit } : {}),
            // The server only knows its own messages, not encrypted ones on the phones.
            ...(o.replyTo && !isDeviceMessage(o.replyTo) ? { replyToId: o.replyTo.id } : {}),
          },
        });
        upsert(made);
        live.sent(id);
      } catch (err) {
        // Encryption was turned on a moment ago: fetch the chat again so new messages go
        // encrypted, and say so instead of the server's words for older apps.
        const turnedOn = err instanceof ApiError && err.code === "ENCRYPTED_CHAT";
        if (turnedOn) loadConv();
        setOutgoing((all) =>
          all.map((x) =>
            x.nonce === o.nonce
              ? {
                  ...x,
                  state: "failed",
                  error: turnedOn
                    ? o.photos.length
                      ? "Photos can't be sent while encryption is on."
                      : "Encryption was just turned on."
                    : err instanceof ApiError
                      ? err.message
                      : "Something went wrong.",
                }
              : x,
          ),
        );
      }
    },
    [id, upsert, secureStatus, lasts, loadConv],
  );

  /**
   * Try a message that didn't go once more. One written before encryption was turned on goes
   * encrypted now (photos can't, so those stay as they are).
   */
  const retry = useCallback(
    (o: Outgoing) => {
      if (o.secure || !secure || o.photos.length > 0) {
        deliver(o);
        return;
      }
      setOutgoing((all) => all.filter((x) => x.nonce !== o.nonce));
      deliver({ ...o, nonce: newMessageId(), secure: true });
    },
    [deliver, secure],
  );

  async function send() {
    // Not yet known whether this chat is encrypted: ask again, and wait rather than guess.
    if (convPending) {
      loadConv();
      return;
    }
    const content = text.trim();
    if (editing) {
      if (!content || saving) return;
      setSaving(true);
      try {
        if (isDeviceMessage(editing)) {
          if (!e2ee.client || !editing.nonce) throw new E2eeNotice("not-ready", "Try again.");
          await e2ee.client.edit(id, editing.nonce, content);
        } else {
          upsert(
            await api<Message>(`/channels/${id}/messages/${editing.id}`, {
              method: "PATCH",
              body: { content },
            }),
          );
        }
        setEditing(null);
        setText("");
      } catch (err) {
        // Encryption was turned on a moment ago: a plain message can't take new words now.
        const turnedOn = err instanceof ApiError && err.code === "ENCRYPTED_CHAT";
        if (turnedOn) {
          loadConv();
          setEditing(null);
          setText("");
        }
        sheet({
          title: "Not changed",
          line: turnedOn
            ? "Encryption is on in this chat now, so messages from before can't be changed."
            : said(err, "Try again."),
          actions: [],
        });
      } finally {
        setSaving(false);
      }
      return;
    }
    if (!content && photos.length === 0) return;
    // Photos can't go encrypted. (They can only be here if they were picked just before
    // encryption was turned on.)
    if (secure && photos.length > 0) {
      sheet({
        title: "Photos can't be sent",
        line: "Encryption is on in this chat, and photos stay off while it's on. Take them out to send your message.",
        actions: [],
      });
      return;
    }
    Haptics.selectionAsync();
    const o: Outgoing = {
      nonce: secure ? newMessageId() : nonce(),
      content,
      replyTo,
      photos,
      state: "sending",
      ...(secure ? { secure: true } : {}),
    };
    setText("");
    setInputHeight(INPUT_MIN);
    setPhotos([]);
    setReplyTo(null);
    deliver(o);
  }

  async function pickPhotos() {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsMultipleSelection: true,
      selectionLimit: MAX_PHOTOS,
      quality: 0.85,
    });
    if (res.canceled) return;
    // Seen big first, with a caption and how long they last.
    setPreview([...photos, ...res.assets].slice(0, MAX_PHOTOS));
  }

  /** Send from the photo preview. */
  function sendPhotos(picked: Photo[], caption: string, viewLimit: 1 | 2 | undefined) {
    Haptics.selectionAsync();
    setPreview(null);
    setPhotos([]);
    setText("");
    setInputHeight(INPUT_MIN);
    const o: Outgoing = {
      nonce: nonce(),
      content: caption,
      replyTo,
      photos: picked,
      state: "sending",
      ...(viewLimit ? { viewLimit } : {}),
    };
    setReplyTo(null);
    deliver(o);
  }

  /** Tap a photo: full screen. A view-once photo is asked for (which uses a view). */
  const openPhoto = useCallback(
    async (m: Message, index: number) => {
      if (!m.viewLimit) {
        const images = m.attachments.filter((a) => a.kind === "image");
        setViewer({ photos: images.map((a) => mediaSource(a.url)), start: index });
        return;
      }
      if (m.author.id === meId) return;
      try {
        const opened = await api<OpenedPhoto>(`/channels/${id}/messages/${m.id}/open`, {
          body: {},
        });
        setMessages(
          (list) =>
            list?.map((x) => (x.id === m.id ? { ...x, viewsLeft: opened.viewsLeft } : x)) ?? list,
        );
        setViewer({
          photos: opened.urls.map((uri) => ({ uri })),
          start: 0,
          seconds: opened.seconds,
          note: opened.viewsLeft
            ? "You can open this once more."
            : "This photo is gone once it closes.",
        });
      } catch (err) {
        sheet({
          title: "Can't open it",
          line: err instanceof ApiError ? err.message : "Try again.",
          actions: [],
        });
      }
    },
    [id, meId, sheet],
  );

  const react = useCallback(
    async (m: Message, emoji: string) => {
      const on = !m.reactions.some((r) => r.emoji === emoji && r.me);
      adjust(m.id, emoji, on, true);
      try {
        if (isDeviceMessage(m)) {
          if (!e2ee.client || !m.nonce) throw new E2eeNotice("not-ready", "Try again.");
          await e2ee.client.react(id, m.nonce, emoji, !on);
        } else {
          await api(`/channels/${id}/messages/${m.id}/reactions/${encodeURIComponent(emoji)}/@me`, {
            method: on ? "PUT" : "DELETE",
          });
        }
      } catch (err) {
        adjust(m.id, emoji, !on, true);
        sheet({
          title: "Reaction not added",
          line: said(err, "Try again."),
          actions: [],
        });
      }
    },
    [adjust, id, sheet],
  );

  const reply = useCallback((m: Message) => {
    setEditing(null);
    setReplyTo(m);
    input.current?.focus();
  }, []);

  /**
   * Unsend, the rule people asked for: any time before they've seen it, and for 2 minutes after
   * it's sent. After that, "Delete for you" is still there.
   */
  const unsendable = useCallback(
    (m: Message) => {
      if (Date.now() - Date.parse(m.createdAt) <= MESSAGE_UNSEND_WINDOW_MS) return true;
      if (isDeviceMessage(m)) {
        const seq = seqOf(m.id);
        return !Object.values(seenDevice).some((x) => seqOf(x) >= seq);
      }
      return !Object.values(seenBy).some((x) => !olderId(x, m.id));
    },
    [seenBy, seenDevice],
  );

  /** Long-press: react, reply, copy, and edit or delete yours, or report someone else's. */
  const menu = useCallback(
    (m: Message) => {
      const mine = m.author.id === meId;
      // While encryption is on, a plain message from before can't be changed: the new words
      // would be readable on the server (it refuses them too).
      const editable =
        mine &&
        !m.hidden &&
        m.content &&
        canStillEdit(m.createdAt) &&
        (isDeviceMessage(m) || !secure);
      sheet({
        top: m.hidden
          ? undefined
          : (close) => (
              <View style={s.quick} accessibilityRole="menu">
                {QUICK_REACTIONS.map((e) => {
                  const on = m.reactions.some((r) => r.emoji === e && r.me);
                  return (
                    <Pressable
                      key={e}
                      onPress={() => {
                        close();
                        react(m, e);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={on ? `Take back ${e}` : `React with ${e}`}
                      style={({ pressed }) => [
                        s.quickOne,
                        on && { backgroundColor: t.colors.surfaceRaised, borderColor: accent },
                        pressed && { transform: [{ scale: 0.92 }] },
                      ]}
                    >
                      <Text style={s.quickEmoji}>{e}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ),
        actions: [
          ...(m.hidden
            ? []
            : [{ label: "Reply", icon: "ArrowBendUpLeft" as const, onPress: () => reply(m) }]),
          ...(m.content && !m.hidden
            ? [
                {
                  label: "Copy text",
                  icon: "Copy" as const,
                  onPress: () => Clipboard.setStringAsync(m.content),
                },
              ]
            : []),
          ...(editable
            ? [
                {
                  label: "Edit",
                  icon: "NotePencil" as const,
                  onPress: () => {
                    setReplyTo(null);
                    setEditing(m);
                    setText(m.content);
                    input.current?.focus();
                  },
                },
              ]
            : []),
          // Encrypted messages are only on the phones: there's nothing on the server to hide.
          ...(isDm && !isDeviceMessage(m)
            ? [
                {
                  label: "Delete for you",
                  icon: "EyeSlash" as const,
                  onPress: async () => {
                    setMessages((list) => list?.filter((x) => x.id !== m.id) ?? list);
                    try {
                      await api(`/channels/${id}/messages/${m.id}/hide`, { body: {} });
                    } catch (err) {
                      load();
                      sheet({
                        title: "Not deleted",
                        line: err instanceof ApiError ? err.message : "Try again.",
                        actions: [],
                      });
                    }
                  },
                },
              ]
            : []),
          ...(mine && (!isDm || unsendable(m))
            ? [
                {
                  label: isDm ? "Unsend" : "Delete",
                  icon: "Trash" as const,
                  danger: true,
                  onPress: () =>
                    sheet({
                      title: isDm ? "Unsend this message?" : "Delete this message?",
                      line: isDm
                        ? "It's removed for everyone in this chat."
                        : "It's gone for everyone in this room.",
                      actions: [
                        {
                          label: isDm ? "Unsend" : "Delete",
                          icon: "Trash",
                          danger: true,
                          onPress: async () => {
                            try {
                              if (isDeviceMessage(m)) {
                                if (!e2ee.client || !m.nonce) {
                                  throw new E2eeNotice("not-ready", "Try again.");
                                }
                                await e2ee.client.remove(id, m.nonce);
                              } else {
                                await api(`/channels/${id}/messages/${m.id}`, {
                                  method: "DELETE",
                                });
                              }
                              setMessages((list) => list?.filter((x) => x.id !== m.id) ?? list);
                            } catch (err) {
                              sheet({
                                title: "Not deleted",
                                line: said(err, "Try again."),
                                actions: [],
                              });
                            }
                          },
                        },
                      ],
                    }),
                },
              ]
            : mine
              ? []
              : [
                  {
                    label: "Report message",
                    icon: "Flag" as const,
                    danger: true,
                    onPress: () =>
                      safety.report(
                        "message",
                        m.id,
                        m.author,
                        // Encrypted: the report carries this one message and the proof it's theirs.
                        isDeviceMessage(m) && m.nonce
                          ? { channelId: id, messageId: m.nonce }
                          : undefined,
                      ),
                  },
                  {
                    label: `Block @${m.author.username}`,
                    icon: "Prohibit" as const,
                    danger: true,
                    onPress: () => safety.block(m.author),
                  },
                ]),
        ],
      });
    },
    [
      accent,
      id,
      meId,
      react,
      reply,
      safety,
      sheet,
      t.colors.surfaceRaised,
      s.quickOne,
      s.quickEmoji,
      s.quick,
      unsendable,
      load,
      isDm,
      secure,
    ],
  );

  // "Seen" goes under your newest message that the others have read.
  const seenUpTo = Object.values(seenBy).reduce<string | null>(
    (best, x) => (!best || olderId(best, x) ? x : best),
    null,
  );
  const myNewest = messages?.find((m) => m.author.id === meId && !m.type.startsWith("system_"));
  // "Sent" or "Seen" goes under your message when it's the last thing said (as on Instagram).
  const lastSaid = messages?.find((m) => !m.type.startsWith("system_"));
  const statusId =
    isDm && outgoing.length === 0 && myNewest && lastSaid?.id === myNewest.id ? myNewest.id : null;
  const seen = myNewest
    ? isDeviceMessage(myNewest)
      ? Object.values(seenDevice).some((x) => seqOf(x) >= seqOf(myNewest.id))
      : Boolean(seenUpTo && !olderId(seenUpTo, myNewest.id))
    : false;
  const delivery: "sent" | "seen" = seen ? "seen" : "sent";
  /**
   * The other person turned encryption on and this phone hasn't said OK yet: the bar asks, in
   * place of the message box. The one who turned it on never sees it.
   */
  const mustDecide =
    isDm &&
    conv?.type === "dm" &&
    !conv.request &&
    encryptedBy !== null &&
    encryptedBy !== meId &&
    acked === false;

  const rows = useMemo<Row[]>(
    () => [
      ...[...outgoing].reverse().map((o) => ({ kind: "outgoing" as const, o })),
      ...(messages ?? []).map((m) => ({ kind: "message" as const, m })),
    ],
    [messages, outgoing],
  );

  const closeViewer = useCallback(() => setViewer(null), []);

  const typers = Object.keys(typing).map(
    (uid) => messages?.find((m) => m.author.id === uid)?.author.displayName ?? "Someone",
  );
  const canSend =
    !convPending &&
    (editing ? text.trim().length > 0 && !saving : text.trim().length > 0 || photos.length > 0);

  return (
    <AppScreen>
      {own ? (
        // Now Playing: every conversation is lit in its own colour.
        <LinearGradient
          colors={[`${own.accent}38`, `${own.accent}10`, "transparent"]}
          locations={[0, 0.45, 1]}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : null}
      {isDm && conv ? (
        <ChatHeader conv={conv} meId={meId} secure={secure} />
      ) : (
        <TopBar title={title ?? "Chat"} />
      )}
      {isDm && secure && secureReady && codeChanged ? (
        // Their key is not the one this device knows: nothing new from them is trusted until
        // you've checked the code and accepted it. (The lock in the header says it's encrypted.)
        <Pressable
          onPress={() => {
            if (them) {
              router.push({
                pathname: "/chat/safety",
                params: { userId: them.id, name: them.displayName },
              });
            }
          }}
          accessibilityRole="button"
          accessibilityLabel={`${them?.displayName}'s security code changed`}
          accessibilityHint="Opens the security code for this chat"
          style={({ pressed }) => [s.notice, pressed && s.dim]}
        >
          <View style={[s.noticeLock, { borderColor: t.colors.danger }]}>
            <Icon name="WarningCircle" size={14} color={t.colors.danger} />
            <Text style={[s.noticeLockText, { color: t.colors.text }]}>
              Security code changed. Check it
            </Text>
          </View>
        </Pressable>
      ) : null}
      {isDm && conv?.disappearAfter ? (
        <DisappearPill seconds={conv.disappearAfter} onPress={setTimer} />
      ) : null}
      <KeyboardAvoidingView behavior="padding" style={s.fill}>
        {!messages ? (
          <Loading shape="chat" />
        ) : (
          <SwipeUp
            enabled={isDm && canDisappear(conv)}
            on={Boolean(conv?.disappearAfter)}
            atNewest={atNewest}
            onOpen={setTimer}
          >
            <FlatList
              inverted
              // Nothing of the system's own at the newest end: the swipe up lives there.
              bounces={false}
              overScrollMode="never"
              scrollEventThrottle={16}
              onScroll={(e) => {
                atNewest.value = e.nativeEvent.contentOffset.y <= 2;
              }}
              data={rows}
              keyExtractor={(r) => (r.kind === "message" ? r.m.id : `out-${r.o.nonce}`)}
              contentContainerStyle={s.list}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item, index }) => {
                if (item.kind === "outgoing") {
                  return (
                    <OutgoingRow o={item.o} accent={accent} onAccent={onAccent} onRetry={retry} />
                  );
                }
                const m = item.m;
                const above = rows[index + 1];
                const sameRun = above?.kind === "message" && above.m.author.id === m.author.id;
                return (
                  <MessageRow
                    m={m}
                    mine={m.author.id === meId}
                    showName={kind !== "dm" && !sameRun}
                    status={m.id === statusId ? delivery : null}
                    accent={accent}
                    accent2={accent2}
                    onAccent={onAccent}
                    onReply={reply}
                    onReact={react}
                    onMenu={menu}
                    onOpenPhoto={openPhoto}
                  />
                );
              }}
              ListEmptyComponent={
                <Text style={s.empty}>
                  {problem ?? (secure && !secureReady ? "" : "No messages yet. Say hi.")}
                </Text>
              }
            />
          </SwipeUp>
        )}
        {typers.length ? (
          <Text style={s.typing} accessibilityLiveRegion="polite" numberOfLines={1}>
            {typers.length === 1
              ? `${typers[0]} is typing…`
              : `${typers.slice(0, 2).join(" and ")}${typers.length > 2 ? " and others" : ""} are typing…`}
          </Text>
        ) : null}
        {conv?.request ? (
          <RequestBar
            conv={conv}
            meId={meId}
            onAccepted={(c) => {
              setConv(c);
              if (meId) refreshUnread(meId).catch(() => {});
            }}
            onGone={() => {
              if (meId) refreshUnread(meId).catch(() => {});
              if (router.canGoBack()) router.back();
              else router.replace("/inbox");
            }}
          />
        ) : mustDecide && conv && secureReady ? (
          <EncryptionBar
            conv={conv}
            meId={meId}
            onAccepted={() => setAcked(true)}
            onTurnedOff={(c) => {
              setConv(c);
              if (meId) refreshUnread(meId).catch(() => {});
            }}
          />
        ) : secure && (secureStatus === "needs-approval" || secureStatus === "unavailable") ? (
          <View
            style={{
              gap: 14,
              paddingHorizontal: 16,
              paddingTop: 12,
              paddingBottom: insets.bottom + 16,
            }}
          >
            <Text style={s.awaiting}>{SECURE_WAIT[secureStatus]}</Text>
            <Pill
              size="md"
              label="Use encrypted chats on this phone"
              onPress={() => router.push("/encrypted")}
            />
          </View>
        ) : secure && !secureReady ? (
          <Text style={[s.awaiting, { padding: 16, paddingBottom: insets.bottom + 16 }]}>
            {SECURE_WAIT[secureStatus]}
          </Text>
        ) : readOnly === "1" ? (
          <Text style={[s.awaiting, { padding: 16, paddingBottom: insets.bottom + 16 }]}>
            This is an announcement room: moderators post here, and everyone can read and react.
          </Text>
        ) : (
          <View style={[s.composer, { paddingBottom: insets.bottom + 8 }]}>
            {conv?.awaiting ? (
              <Text style={s.awaiting}>
                Your message waits in their requests until they accept. Photos can go once they do.
              </Text>
            ) : null}
            {replyTo || editing ? (
              <View style={s.context}>
                <Icon
                  name={editing ? "NotePencil" : "ArrowBendUpLeft"}
                  size={18}
                  color={t.colors.textSoft}
                />
                <View style={s.fill}>
                  <Text style={s.contextTitle} numberOfLines={1}>
                    {editing
                      ? "Editing your message"
                      : `Replying to ${replyTo?.author.displayName}`}
                  </Text>
                  <Text style={s.contextLine} numberOfLines={1}>
                    {bodyOf((editing ?? replyTo) as Message)}
                  </Text>
                </View>
                <Pressable
                  onPress={() => {
                    if (editing) setText("");
                    setEditing(null);
                    setReplyTo(null);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={editing ? "Stop editing" : "Cancel reply"}
                  style={s.iconButton}
                >
                  <Icon name="X" size={18} color={t.colors.text} />
                </Pressable>
              </View>
            ) : null}
            {photos.length ? (
              <View style={s.picked}>
                {photos.map((p, i) => (
                  <View key={p.uri}>
                    <Image source={{ uri: p.uri }} style={s.pickedPhoto} contentFit="cover" />
                    <Pressable
                      onPress={() => setPhotos((all) => all.filter((_, j) => j !== i))}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove photo ${i + 1}`}
                      hitSlop={8}
                      style={s.unpick}
                    >
                      <Icon name="X" size={14} color="#ffffff" />
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}
            <View style={s.row}>
              {!editing && !conv?.awaiting && !secure ? (
                <Pressable
                  onPress={pickPhotos}
                  disabled={photos.length >= MAX_PHOTOS}
                  accessibilityRole="button"
                  accessibilityLabel="Add photos"
                  style={[s.iconButton, photos.length >= MAX_PHOTOS && s.dim]}
                >
                  <Icon name="Image" size={24} color={t.colors.text} />
                </Pressable>
              ) : null}
              <TextInput
                ref={input}
                value={text}
                onChangeText={(v) => {
                  setText(v);
                  // "Typing…" isn't sent in an encrypted chat: it would tell the server when.
                  // Nor before the chat has said whether it is one.
                  if (v.trim() && !editing && !secure && !convPending) live.typing(id);
                }}
                placeholder={editing ? "Edit message" : `Message ${title ?? ""}`.trim()}
                placeholderTextColor={t.colors.textMuted}
                selectionColor={accent}
                cursorColor={accent}
                multiline
                maxLength={4000}
                // Grows with the text instead of showing a scrollbar, up to a few lines.
                onContentSizeChange={(e) =>
                  setInputHeight(
                    Math.min(
                      INPUT_MAX,
                      Math.max(INPUT_MIN, Math.ceil(e.nativeEvent.contentSize.height) + 2),
                    ),
                  )
                }
                onKeyPress={(e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
                  if (!ENTER_SENDS) return;
                  const key = e.nativeEvent as TextInputKeyPressEventData & {
                    shiftKey?: boolean;
                    isComposing?: boolean;
                  };
                  if (key.key === "Enter" && !key.shiftKey && !key.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
                style={[s.input, { height: inputHeight }, ENTER_SENDS && s.inputWeb]}
                accessibilityLabel={editing ? "Edit message" : "Message"}
                accessibilityHint={
                  ENTER_SENDS ? "Enter sends. Shift and Enter starts a new line." : undefined
                }
              />
              <Pressable
                onPress={send}
                disabled={!canSend}
                accessibilityRole="button"
                accessibilityLabel={editing ? "Save changes" : "Send"}
                accessibilityState={{ disabled: !canSend }}
                style={[s.send, { backgroundColor: accent }, !canSend && s.dim]}
              >
                <Icon name={editing ? "CheckBold" : "ArrowUpBold"} size={20} color={onAccent} />
              </Pressable>
            </View>
          </View>
        )}
      </KeyboardAvoidingView>
      <PhotoSend
        photos={preview}
        caption={text}
        canLimit={isDm}
        onCancel={() => setPreview(null)}
        onSend={sendPhotos}
      />
      <PhotoViewer
        photos={viewer?.photos ?? null}
        start={viewer?.start}
        seconds={viewer?.seconds}
        note={viewer?.note}
        onClose={closeViewer}
      />
    </AppScreen>
  );
}

/**
 * A conversation's header: who it's with (their picture, name and badge), and whether they're
 * around right now; tap it for their profile. Groups show their name and how many are in it.
 * While end-to-end encryption is on, a lock sits next to the name; tap it for the security code.
 */
function ChatHeader({
  conv,
  meId,
  secure,
}: {
  conv: Conversation;
  meId: string | null;
  secure: boolean;
}) {
  const { t } = useTheme();
  const s = useStyles(make);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const others = conv.recipients.filter((r) => r.id !== meId);
  const one = conv.type === "dm" ? others[0] : undefined;
  const status = usePresence(one?.id);
  const name = conv.name ?? others.map((r) => r.displayName).join(", ");
  const line = one
    ? status === "online"
      ? "Active now"
      : status === "idle"
        ? "Away"
        : status === "dnd"
          ? "Busy"
          : `@${one.username}`
    : `${conv.recipients.length} people`;
  const lock = secure && one !== undefined;
  const openSafety = () => {
    if (one) {
      router.push({
        pathname: "/chat/safety",
        params: { userId: one.id, name: one.displayName },
      });
    }
  };
  return (
    <View style={[s.head, { paddingTop: insets.top + 4 }]}>
      <Pressable
        onPress={() => leave(router, "/inbox")}
        accessibilityRole="button"
        accessibilityLabel="Back"
        style={s.headIcon}
      >
        <Icon name="CaretLeft" size={24} color={t.colors.text} />
      </Pressable>
      <Pressable
        onPress={() =>
          one && router.push({ pathname: "/user/[username]", params: { username: one.username } })
        }
        disabled={!one}
        accessibilityRole={one ? "link" : "header"}
        accessibilityLabel={`${name}${lock ? ", end-to-end encrypted" : ""}. ${line}`}
        // The lock inside can't be reached on its own by a screen reader: the same choice is here.
        accessibilityActions={lock ? [{ name: "security", label: "Security code" }] : undefined}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === "security") openSafety();
        }}
        style={s.headWho}
      >
        {one ? (
          <View>
            <Avatar user={one} size={38} />
            {status === "online" ? <View style={s.onlineDot} /> : null}
          </View>
        ) : null}
        <View style={s.fill}>
          <View style={s.headNameRow}>
            <Text style={s.headName} numberOfLines={1}>
              {name}
            </Text>
            {one ? <Verified kind={one.verified} size={15} /> : null}
            {lock ? (
              <Pressable
                onPress={openSafety}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel="End-to-end encrypted. Security code"
                style={({ pressed }) => [s.headLock, pressed && s.dim]}
              >
                <Icon name="Lock" size={15} color={t.colors.textSoft} />
              </Pressable>
            ) : null}
          </View>
          <Text style={[s.headLine, status === "online" && s.headOnline]} numberOfLines={1}>
            {line}
          </Text>
        </View>
      </Pressable>
      <Pressable
        onPress={() => router.push({ pathname: "/chat/settings", params: { id: conv.id } })}
        accessibilityRole="button"
        accessibilityLabel="Chat settings: encryption, disappearing messages and colour"
        style={s.headIcon}
      >
        <Icon name="DotsThreeBold" size={22} color={t.colors.text} />
      </Pressable>
    </View>
  );
}

/**
 * A message request, in place of the message box: who it's from, that they can't tell you've
 * read it, and Block, Delete or Accept. Replying isn't offered until you accept.
 */
function RequestBar({
  conv,
  meId,
  onAccepted,
  onGone,
}: {
  conv: Conversation;
  meId: string | null;
  onAccepted: (c: Conversation) => void;
  onGone: () => void;
}) {
  const s = useStyles(make);
  const insets = useSafeAreaInsets();
  const sheet = useSheet();
  const [busy, setBusy] = useState(false);
  const them = conv.recipients.find((r) => r.id !== meId);
  const name = them?.displayName ?? "Someone";
  const failed = (err: unknown) =>
    sheet({
      title: "That didn't work",
      line: err instanceof ApiError ? err.message : "Try again.",
      actions: [],
    });

  async function accept() {
    setBusy(true);
    try {
      onAccepted(await api<Conversation>(`/users/@me/channels/${conv.id}/accept`, { body: {} }));
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
  }
  function remove() {
    sheet({
      title: "Delete this request?",
      line: `It leaves your Requests. ${name} isn't told.`,
      actions: [
        {
          label: "Delete",
          icon: "Trash",
          danger: true,
          onPress: async () => {
            try {
              await api(`/users/@me/channels/${conv.id}/recipients/@me`, { method: "DELETE" });
              onGone();
            } catch (err) {
              failed(err);
            }
          },
        },
      ],
    });
  }
  function block() {
    if (!them) return;
    sheet({
      title: `Block ${name}?`,
      line: "They can't message you, follow you or see your posts. They aren't told.",
      actions: [
        {
          label: "Block",
          icon: "Prohibit",
          danger: true,
          onPress: async () => {
            try {
              await api(`/users/@me/blocks/${them.id}`, { method: "PUT" });
              await api(`/users/@me/channels/${conv.id}/recipients/@me`, {
                method: "DELETE",
              }).catch(() => {});
              onGone();
            } catch (err) {
              failed(err);
            }
          },
        },
      ],
    });
  }

  return (
    <View style={[s.request, { paddingBottom: insets.bottom + 12 }]}>
      <Text style={s.requestTitle}>{name} wants to message you</Text>
      <Text style={s.requestLine}>
        They won't know you've seen it until you accept. Photos and files arrive once you do.
      </Text>
      <View style={s.requestActions}>
        <Pill size="md" kind="ghost" label="Block" onPress={block} style={s.fill} />
        <Pill size="md" kind="ghost" label="Delete" onPress={remove} style={s.fill} />
        <Pill
          size="md"
          label="Accept"
          pending={busy}
          pendingLabel="Accepting"
          onPress={accept}
          style={s.fill}
        />
      </View>
    </View>
  );
}

/**
 * The other person turned end-to-end encryption on, in place of the message box until this
 * phone answers. OK joins the encrypted chat on this phone; Turn off turns it off for both.
 */
function EncryptionBar({
  conv,
  meId,
  onAccepted,
  onTurnedOff,
}: {
  conv: Conversation;
  meId: string | null;
  onAccepted: () => void;
  onTurnedOff: (c: Conversation) => void;
}) {
  const { t } = useTheme();
  const s = useStyles(make);
  const insets = useSafeAreaInsets();
  const sheet = useSheet();
  const [busy, setBusy] = useState<"ok" | "off" | null>(null);
  const by = conv.recipients.find((r) => r.id === conv.encryptedBy && r.id !== meId);
  const name = by?.displayName ?? "They";
  const failed = (err: unknown) =>
    sheet({
      title: "That didn't work",
      line: err instanceof ApiError ? err.message : "Check that you're online and try again.",
      actions: [],
    });

  async function ok() {
    if (busy) return;
    setBusy("ok");
    try {
      await acceptEncryption(conv);
      onAccepted();
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }
  async function off() {
    if (busy) return;
    setBusy("off");
    try {
      onTurnedOff((await setEncryption(conv, false)).conv);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <View
      style={[s.request, { paddingBottom: insets.bottom + 12 }]}
      accessibilityLiveRegion="polite"
    >
      <View style={s.encryptTitleRow}>
        <Icon name="Lock" size={17} color={t.colors.heading} />
        <Text style={s.requestTitle}>{name} turned on encryption</Text>
      </View>
      <Text style={s.requestLine}>New messages are locked on your phones.</Text>
      <View style={s.requestActions}>
        <Pill
          size="md"
          kind="ghost"
          label="Turn off"
          pending={busy === "off"}
          pendingLabel="Turning off"
          onPress={off}
          style={s.fill}
        />
        <Pill
          size="md"
          label="OK"
          pending={busy === "ok"}
          pendingLabel="Getting ready"
          onPress={ok}
          style={s.fill}
        />
      </View>
    </View>
  );
}

/** A message on its way: "Sending", or "Not sent" with the reason and a tap to try again. */
function OutgoingRow({
  o,
  accent,
  onAccent,
  onRetry,
}: {
  o: Outgoing;
  accent: string;
  onAccent: string;
  onRetry: (o: Outgoing) => void;
}) {
  const { t } = useTheme();
  const s = useStyles(make);
  const failed = o.state === "failed";
  return (
    <Pressable
      onPress={failed ? () => onRetry(o) : undefined}
      disabled={!failed}
      accessibilityRole={failed ? "button" : undefined}
      accessibilityLabel={
        failed
          ? `Not sent: ${o.content || "photo"}. ${o.error ?? ""} Tap to try again.`
          : `Sending: ${o.content || "photo"}`
      }
      style={s.outRow}
    >
      <View style={[s.outBubble, { backgroundColor: accent }, !failed && s.sending]}>
        {o.photos.length ? (
          <Text style={[s.outText, { color: onAccent }]}>
            {o.photos.length === 1 ? "Photo" : `${o.photos.length} photos`}
          </Text>
        ) : null}
        {o.content ? <Text style={[s.outText, { color: onAccent }]}>{o.content}</Text> : null}
      </View>
      <Text style={[s.outState, failed && { color: t.colors.danger }]}>
        {failed
          ? `Not sent. ${o.error ?? ""} Tap to try again.`
          : `Sending · ${timeOf(new Date().toISOString())}`}
      </Text>
    </Pressable>
  );
}

/** A conversation's own colour (Now Playing): one of Realm's four, picked from its id so it stays. */
function chatColour(id: string) {
  return themes[chatAccent(id)];
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    notice: { alignItems: "center", paddingVertical: 6 },
    noticeLock: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      minHeight: 28,
      paddingHorizontal: 11,
      borderRadius: 999,
      backgroundColor: "rgba(11,11,14,0.65)",
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: "rgba(255,255,255,0.14)",
    },
    noticeLockText: {
      fontFamily: t.fonts.bold,
      fontSize: 12.5 * t.textScale,
      color: t.colors.textSoft,
    },
    noticeText: {
      fontFamily: t.fonts.bold,
      fontSize: 12.5 * t.textScale,
      color: t.colors.textSoft,
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: 999,
      overflow: "hidden",
      backgroundColor: "rgba(11,11,14,0.65)",
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: "rgba(255,255,255,0.14)",
    },
    list: { paddingHorizontal: 10, paddingVertical: 12 },
    empty: {
      fontFamily: t.fonts.body,
      fontSize: 15 * t.textScale,
      color: t.colors.textSoft,
      textAlign: "center",
      padding: 24,
      // No transform of its own: the inverted list flips this text back itself, and on Android
      // that flip is `scale: -1` (both ways). A `scaleY: -1` here replaced it and left the text
      // mirrored on Android phones.
    },
    typing: {
      fontFamily: t.fonts.body,
      fontSize: 13.5 * t.textScale,
      color: t.colors.textSoft,
      paddingHorizontal: 16,
      paddingBottom: 4,
    },
    composer: {
      paddingHorizontal: 10,
      paddingTop: 8,
      gap: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.colors.border,
      backgroundColor: t.colors.bg,
    },
    context: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingLeft: 8,
      borderRadius: 14,
      backgroundColor: t.colors.surface,
    },
    contextTitle: { fontFamily: t.fonts.bold, fontSize: 13.5 * t.textScale, color: t.colors.text },
    contextLine: {
      fontFamily: t.fonts.body,
      fontSize: 13.5 * t.textScale,
      color: t.colors.textSoft,
    },
    picked: { flexDirection: "row", gap: 8, paddingHorizontal: 4 },
    pickedPhoto: {
      width: 64,
      height: 64,
      borderRadius: 12,
      backgroundColor: t.colors.surfaceRaised,
    },
    unpick: {
      position: "absolute",
      top: 3,
      right: 3,
      width: 22,
      height: 22,
      borderRadius: 11,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "rgba(11,11,14,0.75)",
    },
    row: { flexDirection: "row", alignItems: "flex-end", gap: 6 },
    iconButton: { width: 44, height: 46, alignItems: "center", justifyContent: "center" },
    // minWidth 0 lets the box shrink, so the send button never gets pushed off the edge.
    input: {
      flex: 1,
      minWidth: 0,
      minHeight: INPUT_MIN,
      maxHeight: INPUT_MAX,
      borderRadius: 23,
      borderWidth: 1.5,
      borderColor: t.colors.borderStrong,
      backgroundColor: t.colors.surfaceSunken,
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 12,
      fontFamily: t.fonts.body,
      fontSize: 15.5 * t.textScale,
      color: t.colors.text,
    },
    send: {
      width: 46,
      height: 46,
      borderRadius: 23,
      alignItems: "center",
      justifyContent: "center",
    },
    dim: { opacity: 0.45 },
    head: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 4,
      paddingBottom: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.colors.border,
    },
    headIcon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    headWho: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 },
    headNameRow: { flexDirection: "row", alignItems: "center", gap: 4 },
    headLock: { marginLeft: 2 },
    headName: {
      fontFamily: t.fonts.bold,
      fontSize: 16.5 * t.textScale,
      color: t.colors.text,
      flexShrink: 1,
    },
    headLine: {
      fontFamily: t.fonts.body,
      fontSize: 13 * t.textScale,
      color: t.colors.textSoft,
      marginTop: 1,
    },
    headOnline: { color: t.colors.presence },
    onlineDot: {
      position: "absolute",
      right: -1,
      bottom: -1,
      width: 13,
      height: 13,
      borderRadius: 7,
      borderWidth: 2.5,
      borderColor: t.colors.bg,
      backgroundColor: t.colors.presence,
    },
    // No scrollbar or focus ring drawn by the browser on the message box.
    inputWeb: { outlineStyle: "none", scrollbarWidth: "none" } as object,
    awaiting: {
      fontFamily: t.fonts.body,
      fontSize: 13 * t.textScale,
      color: t.colors.textSoft,
      paddingHorizontal: 6,
    },
    request: {
      paddingHorizontal: 16,
      paddingTop: 14,
      gap: 6,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.colors.border,
      backgroundColor: t.colors.bg,
    },
    requestTitle: {
      fontFamily: t.fonts.displayBold,
      fontSize: 17 * t.textScale,
      color: t.colors.heading,
      textAlign: "center",
    },
    requestLine: {
      fontFamily: t.fonts.body,
      fontSize: 14 * t.textScale,
      lineHeight: 20 * t.textScale,
      color: t.colors.textSoft,
      textAlign: "center",
    },
    requestActions: { flexDirection: "row", gap: 8, marginTop: 8 },
    encryptTitleRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 7,
    },
    quick: { flexDirection: "row", justifyContent: "space-between", gap: 6 },
    quickOne: {
      flex: 1,
      height: 52,
      borderRadius: 16,
      borderWidth: 1.5,
      borderColor: "transparent",
      alignItems: "center",
      justifyContent: "center",
    },
    quickEmoji: { fontSize: 26 * t.textScale },
    outRow: { alignItems: "flex-end", marginTop: 3 },
    outBubble: {
      maxWidth: 280,
      borderRadius: 18,
      paddingHorizontal: 14,
      paddingVertical: 9,
      gap: 4,
    },
    sending: { opacity: 0.7 },
    outText: {
      fontFamily: t.fonts.body,
      fontSize: 15.5 * t.textScale,
      lineHeight: 21 * t.textScale,
    },
    outState: {
      fontFamily: t.fonts.body,
      fontSize: 12 * t.textScale,
      color: t.colors.textSoft,
      marginTop: 3,
      marginRight: 6,
      maxWidth: 280,
      textAlign: "right",
    },
  });
