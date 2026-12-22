import type { Conversation } from "@realm/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { chatAccent } from "@/chat/colour";
import { syncE2ee, useE2eeStatus } from "@/e2ee";
import { HelperRow } from "@/helper-bot";
import { Icon } from "@/icon";
import { Friends } from "@/inbox/friends";
import { NotesRow } from "@/inbox/notes";
import { SpacesList } from "@/inbox/spaces";
import { ApiError, api } from "@/server";
import { useSession } from "@/session";
import { useSheet } from "@/sheet";
import { Avatar } from "@/social/avatar";
import { GlowTop } from "@/social/glow-top";
import { AppScreen, Empty, Loading, Problem } from "@/social/screen";
import { ago } from "@/social/time";
import { type NativeTheme, themes, useStyles, useTheme } from "@/theme";
import {
  isMuted,
  isUnread,
  markRead,
  refreshUnread,
  setConversations,
  setMuted,
  unreadCount,
  useRequestCount,
  useUnreadState,
} from "@/unread";

type Filter = "all" | "unread" | "groups" | "requests";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "groups", label: "Groups" },
  { id: "requests", label: "Requests" },
];

/** Pressable state on the web also says when the mouse is over it. */
type Hover = { pressed: boolean; hovered?: boolean };

/** On a computer, menus open from a "more" button; on a phone, by holding. */
const POINTER = Platform.OS === "web";

/**
 * Inbox: your messages, one-to-one and group chats. Pinned first, then newest; unread ones in
 * bold with how many are new. Filter to Unread or Groups; Requests holds messages from people
 * you don't know until you accept them. Hold a chat (or use its "more" button) to pin, mute or
 * mark it read; the pencil starts a new one.
 */
export default function Inbox() {
  const { t } = useTheme();
  const s = useStyles(make);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { accent } = useTheme();
  const { session } = useSession();
  const meId = session.status === "signedIn" ? session.user.id : null;
  const state = useUnreadState();
  // Said only where it's true: this device is set up for encrypted chats and has at least one.
  const secureChats = useE2eeStatus() === "ready" && state.conversations.some(locked);
  const sheet = useSheet();
  const [filter, setFilter] = useState<Filter>("all");
  const [section, setSection] = useState<"chats" | "spaces" | "friends">("chats");
  const requestCount = useRequestCount();
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    if (!meId) return;
    refreshUnread(meId)
      .then(() => setError(null))
      .catch((err) =>
        setError(err instanceof ApiError ? err.message : "Couldn't load your chats."),
      );
  }, [meId]);
  useFocusEffect(reload);
  // Pulling the list down asks again, and fetches any encrypted messages that are waiting.
  const [pulling, setPulling] = useState(false);
  const pull = useCallback(async () => {
    if (!meId) return;
    setPulling(true);
    try {
      await Promise.all([refreshUnread(meId), syncE2ee()]);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't load your chats.");
    } finally {
      setPulling(false);
    }
  }, [meId]);

  const items = [...state.conversations]
    .filter((c) =>
      filter === "requests"
        ? c.request
        : c.request
          ? false
          : filter === "unread"
            ? isUnread(c, state)
            : filter === "groups"
              ? c.type === "group_dm"
              : true,
    )
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (b.lastMessage?.createdAt ?? b.createdAt).localeCompare(
          a.lastMessage?.createdAt ?? a.createdAt,
        ),
    );

  const failed = (err: unknown) =>
    sheet({
      title: "That didn't work",
      line: err instanceof ApiError ? err.message : "Try again.",
      actions: [],
    });

  function options(c: Conversation) {
    const name = title(c, meId);
    const muted = isMuted(c.id, state);
    sheet({
      title: name,
      actions: [
        {
          label: c.pinned ? "Unpin" : "Pin to the top",
          icon: "PushPin",
          onPress: async () => {
            try {
              const updated = await api<Conversation>(`/users/@me/channels/${c.id}`, {
                method: "PATCH",
                body: { pinned: !c.pinned },
              });
              setConversations(state.conversations.map((x) => (x.id === c.id ? updated : x)));
            } catch (err) {
              failed(err);
            }
          },
        },
        {
          label: muted ? "Unmute" : "Mute",
          icon: muted ? "SpeakerHigh" : "BellSlash",
          onPress: async () => {
            setMuted(c.id, !muted);
            try {
              await api(`/users/@me/mutes/channel/${c.id}`, {
                method: muted ? "DELETE" : "PUT",
                ...(muted ? {} : { body: {} }),
              });
            } catch (err) {
              setMuted(c.id, muted);
              failed(err);
            }
          },
        },
        ...(isUnread(c, state) && c.lastMessage
          ? [
              {
                label: "Mark as read",
                icon: "CheckBold" as const,
                onPress: () => {
                  const last = c.lastMessage;
                  if (!last) return;
                  markRead(c.id, last.id);
                  api(`/channels/${c.id}/ack`, { body: { messageId: last.id } }).catch(() => {});
                },
              },
            ]
          : []),
      ],
    });
  }

  // The newest chat's colour lights the top (Look B).
  const newest = items[0];
  const glowColour = newest ? themes[newest.colour ?? chatAccent(newest.id)].accent : null;

  return (
    <AppScreen>
      <GlowTop colour={glowColour} />
      <View style={[s.head, { paddingTop: insets.top + 10 }]}>
        <View style={s.titleRow}>
          <Text style={s.title} accessibilityRole="header">
            Messages
          </Text>
          <View style={s.headActions}>
            <Pressable
              onPress={() => router.push("/new-message")}
              accessibilityRole="button"
              accessibilityLabel="New message"
              style={s.icon}
            >
              <Icon name="NotePencil" size={25} color={t.colors.text} />
            </Pressable>
          </View>
        </View>
        {/* Chats, your Spaces and your friends: where all the talking lives. */}
        <View style={s.sections} accessibilityRole="tablist">
          {(
            [
              ["chats", "Chats"],
              ["spaces", "Spaces"],
              ["friends", "Friends"],
            ] as const
          ).map(([id, label]) => {
            const on = section === id;
            return (
              <Pressable
                key={id}
                onPress={() => setSection(id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                style={[s.section, on && { borderBottomColor: t.colors.text }]}
              >
                <Text style={[s.sectionText, on && s.sectionTextOn]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
        {section === "chats" ? (
          <>
            <Text style={s.note}>
              {secureChats
                ? "Chats with a lock are end-to-end encrypted"
                : "Only the people in a chat can open it"}
            </Text>
            <View style={s.chips} accessibilityRole="tablist">
              {FILTERS.map((f) => {
                const on = filter === f.id;
                return (
                  <Pressable
                    key={f.id}
                    onPress={() => setFilter(f.id)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    style={[
                      s.chip,
                      on && { backgroundColor: t.colors.text, borderColor: t.colors.text },
                    ]}
                  >
                    <Text style={[s.chipText, on && { color: t.colors.bg }]}>{f.label}</Text>
                    {f.id === "requests" && requestCount ? (
                      <View style={s.chipCount}>
                        <Text style={s.chipCountText}>
                          {requestCount > 9 ? "9+" : requestCount}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </>
        ) : null}
      </View>
      {section === "spaces" ? (
        <SpacesList />
      ) : section === "friends" ? (
        <Friends />
      ) : error && !state.loaded ? (
        <Problem message={error} onRetry={reload} />
      ) : !state.loaded ? (
        <Loading shape="rows" />
      ) : (
        <FlatList
          data={items}
          refreshing={pulling}
          onRefresh={pull}
          keyExtractor={(c) => c.id}
          renderItem={({ item }) => (
            <Row
              c={item}
              meId={meId}
              unread={unreadCount(item, state)}
              muted={isMuted(item.id, state)}
              accent={accent}
              onLongPress={() => options(item)}
            />
          )}
          ListHeaderComponent={
            filter === "all" ? (
              <>
                <NotesRow />
                <HelperRow />
              </>
            ) : filter === "requests" && items.length ? (
              <Text style={s.requestsNote}>
                Messages from people you don't follow. They won't know you've seen them until you
                accept. Photos and files arrive once you do.
              </Text>
            ) : null
          }
          ListEmptyComponent={
            filter === "requests" ? (
              <Empty
                title="No message requests"
                line="When someone you don't follow messages you, it waits here."
              />
            ) : filter === "all" ? (
              <Empty
                title="No messages yet"
                line="Tap the pencil to message someone, or open their profile and tap Message."
              />
            ) : (
              <Empty
                title={filter === "unread" ? "You're all caught up" : "No group chats yet"}
                line={filter === "unread" ? "Nothing unread right now." : undefined}
              />
            )
          }
        />
      )}
    </AppScreen>
  );
}

function title(c: Conversation, meId: string | null) {
  if (c.name) return c.name;
  const others = c.recipients.filter((r) => r.id !== meId);
  return others.map((r) => r.displayName).join(", ") || "Just you";
}

/**
 * Whether a chat shows a lock: encryption is on in it (for both people), or it's one of the older
 * separate encrypted chats.
 */
const locked = (c: Conversation) => c.encryptedBy != null || c.encryption === "mls";

/** A line a chat made itself ("You turned on encryption"), in a few plain words. */
function systemPreview(c: Conversation, meId: string | null) {
  const m = c.lastMessage;
  if (!m) return "";
  const actor =
    m.authorId === meId ? "You" : c.recipients.find((r) => r.id === m.authorId)?.displayName;
  const what = (() => {
    switch (m.type) {
      case "system_encryption":
        return m.content === "turned off encryption"
          ? "turned off encryption"
          : "turned on encryption";
      case "system_disappear":
        return m.content.startsWith("turned off")
          ? "turned off disappearing messages"
          : "changed disappearing messages";
      case "system_join":
        return "joined";
      case "system_pin":
        return "pinned a message";
      case "system_channel_rename":
        return "renamed the chat";
      case "system_recipient_add":
        return "added someone to the chat";
      case "system_recipient_remove":
        return "left the chat";
      default:
        return "changed the chat";
    }
  })();
  return actor ? `${actor} ${what}` : what.charAt(0).toUpperCase() + what.slice(1);
}

function preview(c: Conversation, meId: string | null, unread = 0) {
  const m = c.lastMessage;
  if (!m) return "Say hi";
  // Several new ones: say how many, as Instagram does.
  if (unread > 1) return unread >= 99 ? "99+ new messages" : `${unread} new messages`;
  if (m.type.startsWith("system_")) return systemPreview(c, meId);
  const who = m.authorId === meId ? "You: " : "";
  const body =
    m.content ||
    (m.place
      ? "Shared a place"
      : m.attachmentKind === "image"
        ? "Photo"
        : m.attachmentKind === "audio"
          ? "Voice message"
          : m.attachmentKind === "video"
            ? "Video"
            : "File");
  return `${who}${body}`;
}

function Row({
  c,
  meId,
  unread,
  muted,
  accent,
  onLongPress,
}: {
  c: Conversation;
  meId: string | null;
  /** How many unread messages (0 when it's read). */
  unread: number;
  muted: boolean;
  accent: string;
  onLongPress: () => void;
}) {
  const { t } = useTheme();
  const s = useStyles(make);
  const router = useRouter();
  const other = c.recipients.find((r) => r.id !== meId) ?? c.recipients[0];
  const name = title(c, meId);
  const secure = locked(c);
  // One of the older separate encrypted chats: its messages are only on this device, and the
  // chat screen reads them from there.
  const legacy = c.encryption === "mls";
  return (
    <Pressable
      onPress={() =>
        router.push({
          pathname: "/chat/[id]",
          params: { id: c.id, title: name, kind: c.type, ...(legacy ? { secure: "1" } : {}) },
        })
      }
      onLongPress={onLongPress}
      accessibilityRole="link"
      accessibilityLabel={`${name}${secure ? ", end-to-end encrypted" : ""}${unread ? `, ${unread} unread` : ""}${muted ? ", muted" : ""}${c.pinned ? ", pinned" : ""}${c.request ? ", message request" : ""}. ${preview(c, meId, unread)}`}
      accessibilityHint={POINTER ? undefined : "Long press to pin, mute or mark as read"}
      style={({ pressed, hovered }: Hover) => [
        s.row,
        (pressed || hovered) && { backgroundColor: t.colors.surface },
      ]}
    >
      {other ? <Avatar user={other} size={52} /> : null}
      <View style={s.fill}>
        <View style={s.top}>
          <Text style={[s.name, unread > 0 && s.strong]} numberOfLines={1}>
            {name}
          </Text>
          {secure ? <Icon name="Lock" size={14} color={t.colors.textSoft} /> : null}
          {c.pinned ? <Icon name="PushPin" size={14} color={t.colors.textSoft} /> : null}
          {muted ? <Icon name="BellSlash" size={14} color={t.colors.textSoft} /> : null}
          {c.lastMessage ? (
            <Text style={[s.when, unread > 0 && { color: t.colors.text }]}>
              {ago(c.lastMessage.createdAt)}
            </Text>
          ) : null}
        </View>
        <View style={s.bottom}>
          <Text style={[s.preview, unread > 0 && s.previewUnread]} numberOfLines={1}>
            {preview(c, meId, unread)}
          </Text>
          {unread > 1 ? (
            <View style={[s.count, { backgroundColor: muted ? t.colors.textSoft : accent }]}>
              <Text style={[s.countText, { color: muted ? t.colors.bg : t.colors.onAccent }]}>
                {unread >= 99 ? "99+" : unread}
              </Text>
            </View>
          ) : unread ? (
            <View style={[s.dot, { backgroundColor: muted ? t.colors.textSoft : accent }]} />
          ) : null}
        </View>
      </View>
      {POINTER ? (
        <Pressable
          onPress={onLongPress}
          accessibilityRole="button"
          accessibilityLabel={`More for ${name}`}
          hitSlop={6}
          style={({ hovered, pressed }: Hover) => [
            s.more,
            (hovered || pressed) && { backgroundColor: t.colors.surfaceRaised },
          ]}
        >
          <Icon name="DotsThreeBold" size={20} color={t.colors.textSoft} />
        </Pressable>
      ) : null}
    </Pressable>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    head: {
      paddingHorizontal: 16,
      paddingBottom: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.colors.border,
    },
    titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    headActions: { flexDirection: "row", alignItems: "center" },
    title: {
      fontFamily: t.fonts.displayBold,
      fontSize: 28 * t.textScale,
      color: t.colors.text,
      letterSpacing: -0.5,
    },
    icon: {
      width: 48,
      height: 48,
      alignItems: "center",
      justifyContent: "center",
      marginRight: -10,
    },
    note: {
      fontFamily: t.fonts.body,
      fontSize: 13.5 * t.textScale,
      color: t.colors.textSoft,
      marginTop: 2,
    },
    chips: { flexDirection: "row", gap: 8, marginTop: 12 },
    sections: {
      flexDirection: "row",
      gap: 4,
      marginTop: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.colors.border,
    },
    section: {
      paddingHorizontal: 14,
      minHeight: 42,
      justifyContent: "center",
      borderBottomWidth: 2.5,
      borderBottomColor: "transparent",
    },
    sectionText: {
      fontFamily: t.fonts.bold,
      fontSize: 15.5 * t.textScale,
      color: t.colors.textSoft,
    },
    sectionTextOn: { color: t.colors.text },
    chip: {
      flexDirection: "row",
      minHeight: 36,
      paddingHorizontal: 14,
      borderRadius: 999,
      borderWidth: 1.5,
      borderColor: t.colors.borderStrong,
      alignItems: "center",
      justifyContent: "center",
    },
    chipText: { fontFamily: t.fonts.bold, fontSize: 14 * t.textScale, color: t.colors.text },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 10,
      minHeight: 72,
    },
    top: { flexDirection: "row", alignItems: "center", gap: 6 },
    name: { flex: 1, fontFamily: t.fonts.bold, fontSize: 16 * t.textScale, color: t.colors.text },
    strong: { fontFamily: t.fonts.bold },
    when: { fontFamily: t.fonts.body, fontSize: 13 * t.textScale, color: t.colors.textSoft },
    bottom: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 },
    preview: {
      flex: 1,
      fontFamily: t.fonts.body,
      fontSize: 14.5 * t.textScale,
      color: t.colors.textSoft,
    },
    previewUnread: { fontFamily: t.fonts.bold, color: t.colors.text },
    dot: { width: 10, height: 10, borderRadius: 5 },
    count: {
      minWidth: 22,
      height: 22,
      borderRadius: 11,
      paddingHorizontal: 6,
      alignItems: "center",
      justifyContent: "center",
    },
    countText: { fontFamily: t.fonts.bold, fontSize: 12 * t.textScale },
    more: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
    },
    chipCount: {
      minWidth: 20,
      height: 20,
      borderRadius: 10,
      paddingHorizontal: 5,
      marginLeft: 6,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "#ff3040",
    },
    chipCountText: { fontFamily: t.fonts.bold, fontSize: 11.5 * t.textScale, color: "#ffffff" },
    requestsNote: {
      fontFamily: t.fonts.body,
      fontSize: 13.5 * t.textScale,
      lineHeight: 19 * t.textScale,
      color: t.colors.textSoft,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
  });
