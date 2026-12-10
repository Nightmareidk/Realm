import { type Conversation, disappearLabel } from "@realm/contracts";
import { E2eeNotice } from "@realm/e2ee";
import { useLocalSearchParams, useRouter } from "expo-router";
import { type ReactNode, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { alert } from "@/alert";
import { canDisappear, useDisappearing } from "@/chat/disappearing";
import { useApi } from "@/data";
import { useE2eeStatus } from "@/e2ee";
import { dmParams, openEncryptedWith, openOrdinaryWith } from "@/e2ee/open-dm";
import { Icon } from "@/icon";
import type { IconName } from "@/icon-paths";
import { useLiveEvent } from "@/live";
import { ApiError, api } from "@/server";
import { useSession } from "@/session";
import { useSheet } from "@/sheet";
import { Avatar } from "@/social/avatar";
import { AppScreen, Loading, Problem, TopBar } from "@/social/screen";
import { Verified } from "@/social/verified";
import { type NativeTheme, THEME_ORDER, themes, useStyles, useTheme } from "@/theme";
import { Toggle } from "@/toggle";

/**
 * A conversation's own settings: who can read it, end-to-end encryption (one-to-one chats, off
 * until you turn it on), disappearing messages, and its colour.
 */
export default function ChatSettings() {
  const { t, accent } = useTheme();
  const s = useStyles(make);
  const router = useRouter();
  const sheet = useSheet();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useSession();
  const meId = session.status === "signedIn" ? session.user.id : null;
  const status = useE2eeStatus();
  const {
    data: conv,
    setData,
    error,
    reload,
  } = useApi<Conversation>(id ? `/users/@me/channels/${id}` : null);
  const [switching, setSwitching] = useState(false);
  const timer = useDisappearing(conv, setData);
  useLiveEvent("CHANNEL_UPDATE", (c) => {
    if (c.id === id) reload();
  });

  if (!conv) {
    return (
      <AppScreen>
        <TopBar title="Chat settings" />
        {error ? <Problem message={error} onRetry={reload} /> : <Loading shape="rows" />}
      </AppScreen>
    );
  }

  const others = conv.recipients.filter((r) => r.id !== meId);
  const one = conv.type === "dm" ? others[0] : undefined;
  const name = conv.name ?? others.map((r) => r.displayName).join(", ");
  const secure = conv.encryption === "mls";
  // The switch is only here when this server and this phone can really do it.
  const offered = one !== undefined && Platform.OS !== "web" && (secure || status !== "off");

  async function go(open: typeof openEncryptedWith, failed: string) {
    if (!one || switching) return;
    setSwitching(true);
    try {
      const dm = await open(one.id);
      // Off this screen and the chat under it, onto the other chat with the same person.
      if (router.canGoBack()) router.back();
      router.replace({ pathname: "/chat/[id]", params: dmParams(dm, name) });
    } catch (err) {
      alert(
        failed,
        err instanceof ApiError || err instanceof E2eeNotice ? err.message : "Try again.",
      );
    } finally {
      setSwitching(false);
    }
  }

  function turnOn() {
    if (status === "needs-approval" || status === "unavailable") {
      router.push("/encrypted");
      return;
    }
    if (status !== "ready") {
      alert("Not ready yet", "This phone is still getting ready. Check that you're online.");
      return;
    }
    sheet({
      title: "Turn on end-to-end encryption?",
      line: [
        `Only your phone and ${name}'s will be able to read these messages. Realm's servers can't.`,
        "Before you do, know this:",
        "•  The messages are saved on this phone only. Delete the app or change phones, and they're gone for good.",
        "•  Words only: no photos, voice or files. And it doesn't open on the website.",
        `•  It starts a new, empty chat with a lock. This one stays in your Inbox as it is.`,
      ].join("\n\n"),
      actions: [
        {
          label: "Turn it on",
          icon: "Lock",
          onPress: () => void go(openEncryptedWith, "Couldn't turn it on"),
        },
      ],
      cancelLabel: "Keep it off",
    });
  }

  function turnOff() {
    sheet({
      title: "Turn off end-to-end encryption?",
      line: `You'll go back to your ordinary chat with ${name}. It keeps its messages when you change phones. The encrypted chat stays in your Inbox, with its lock.`,
      actions: [
        {
          label: "Turn it off",
          icon: "X",
          onPress: () => void go(openOrdinaryWith, "Couldn't turn it off"),
        },
      ],
      cancelLabel: "Keep it on",
    });
  }

  async function setColour(colour: Conversation["colour"]) {
    try {
      setData(
        await api<Conversation>(`/users/@me/channels/${id}`, {
          method: "PATCH",
          body: { colour },
        }),
      );
    } catch (err) {
      alert("Colour not changed", err instanceof ApiError ? err.message : "Try again.");
    }
  }
  const colours = () =>
    sheet({
      title: "Chat colour",
      line: "Everyone in this chat sees it.",
      actions: [
        {
          label: conv.colour ? "Automatic" : "Automatic (now)",
          icon: "Sparkle",
          onPress: () => setColour(null),
        },
        ...THEME_ORDER.map((c) => ({
          label: conv.colour === c ? `${themes[c].name} (now)` : themes[c].name,
          icon: "Palette" as const,
          onPress: () => setColour(c),
        })),
      ],
    });

  return (
    <AppScreen>
      <TopBar title="Chat settings" />
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 28 }]}>
        <View style={s.who}>
          {one ? <Avatar user={one} size={76} /> : null}
          <View style={s.nameRow}>
            <Text style={s.name} numberOfLines={2} accessibilityRole="header">
              {name}
            </Text>
            {one ? <Verified kind={one.verified} size={18} /> : null}
          </View>
          <Text style={s.privacy}>
            {secure
              ? `Only your phone and ${name}'s can read this chat.`
              : one
                ? "Only the two of you can open this chat. If one of you reports a message, Realm's safety team sees that message and nothing else."
                : "Only the people in this chat can open it. If someone reports a message, Realm's safety team sees that message and nothing else."}
          </Text>
        </View>

        {offered ? (
          <View style={s.row}>
            <Icon name="Lock" size={22} color={secure ? accent : t.colors.text} />
            <View style={s.fill}>
              <Text style={s.label}>End-to-end encryption</Text>
              <Text style={s.line}>
                {secure
                  ? "On. Messages are saved on this phone only, and deleting the app deletes them."
                  : "Off. Turn it on for a chat that even Realm's servers can't read."}
              </Text>
            </View>
            <Toggle
              value={secure}
              onValueChange={(on) => (on ? turnOn() : turnOff())}
              disabled={switching || status === "starting"}
              accessibilityLabel="End-to-end encryption"
            />
          </View>
        ) : null}
        {secure && one ? (
          <Row
            icon="ShieldCheck"
            label="Security code"
            line={`Check with ${name} that nobody is in between`}
            onPress={() =>
              router.push({ pathname: "/chat/safety", params: { userId: one.id, name } })
            }
          />
        ) : null}
        <Row
          icon="HourglassMedium"
          label="Disappearing messages"
          line={
            canDisappear(conv)
              ? conv.disappearAfter
                ? `After ${disappearLabel(conv.disappearAfter)}`
                : "Off"
              : "Once the message request is accepted"
          }
          disabled={!canDisappear(conv)}
          onPress={timer}
        />
        <Row
          icon="Palette"
          label="Chat colour"
          line={conv.colour ? themes[conv.colour].name : "Automatic"}
          onPress={colours}
          end={
            conv.colour ? (
              <View style={[s.dot, { backgroundColor: themes[conv.colour].accent }]} />
            ) : undefined
          }
        />
        {one ? (
          <Row
            icon="Eye"
            label="See their profile"
            line={`@${one.username}`}
            onPress={() =>
              router.push({ pathname: "/user/[username]", params: { username: one.username } })
            }
          />
        ) : null}
      </ScrollView>
    </AppScreen>
  );
}

function Row({
  icon,
  label,
  line,
  onPress,
  disabled,
  end,
}: {
  icon: IconName;
  label: string;
  line: string;
  onPress: () => void;
  disabled?: boolean;
  end?: ReactNode;
}) {
  const { t } = useTheme();
  const s = useStyles(make);
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${line}`}
      style={({ pressed }) => [s.row, pressed && s.pressed, disabled && s.dim]}
    >
      <Icon name={icon} size={22} color={t.colors.text} />
      <View style={s.fill}>
        <Text style={s.label}>{label}</Text>
        <Text style={s.line}>{line}</Text>
      </View>
      {end}
      <Icon name="CaretRight" size={18} color={t.colors.textSoft} />
    </Pressable>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    body: { paddingTop: 20 },
    who: { alignItems: "center", gap: 10, paddingHorizontal: 28, paddingBottom: 22 },
    nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    name: {
      fontFamily: t.fonts.displayBold,
      fontSize: 22 * t.textScale,
      color: t.colors.text,
      textAlign: "center",
    },
    privacy: {
      fontFamily: t.fonts.body,
      fontSize: 14 * t.textScale,
      lineHeight: 20 * t.textScale,
      color: t.colors.textSoft,
      textAlign: "center",
      maxWidth: 360,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 14,
      minHeight: 64,
      paddingHorizontal: 20,
      paddingVertical: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.colors.border,
    },
    pressed: { backgroundColor: t.colors.surface },
    dim: { opacity: 0.5 },
    label: { fontFamily: t.fonts.bold, fontSize: 16 * t.textScale, color: t.colors.text },
    line: {
      fontFamily: t.fonts.body,
      fontSize: 14 * t.textScale,
      lineHeight: 20 * t.textScale,
      color: t.colors.textSoft,
      marginTop: 1,
    },
    dot: { width: 20, height: 20, borderRadius: 10 },
  });
