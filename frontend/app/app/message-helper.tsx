import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AiConsentView, useAiConsent } from "@/ai-consent";
import { AiTag, HELPER_NAME, HelperAvatar } from "@/helper-bot";
import { Icon } from "@/icon";
import { ApiError, api } from "@/server";
import { useSession } from "@/session";
import { AppScreen, Loading, TopBar } from "@/social/screen";
import { type NativeTheme, useStyles, useTheme } from "@/theme";
import { Field, Notice, Pill } from "@/ui";

/** Most characters the helper takes, and the most for a report's reason (the server checks too). */
const MAX_MESSAGE = 1000;
const MAX_REASON = 300;

type Turn = { id: number; asked: string; answer: string };
type Note = { tone: "done" | "danger"; text: string };

/** What the person reads for each failure, in plain words. */
function sayError(err: unknown, what: "write" | "report"): string {
  if (err instanceof ApiError) {
    if (err.status === 429) {
      return what === "write"
        ? "You've used today's 20 messages from the helper. Try again tomorrow."
        : "You've sent a lot of reports today. Try again tomorrow.";
    }
    if (err.status === 401) return "Your sign-in has ended. Sign in again, then try once more.";
    if (err.status === 503) return "The helper isn't available right now. Try again soon.";
    if (err.status === 400) {
      return what === "write"
        ? "Type what you want to say (up to 1000 characters)."
        : "Write a short reason (up to 300 characters).";
    }
  }
  return what === "write"
    ? "Couldn't reach Realm. Check your connection and try again."
    : "The report couldn't be sent. Try again.";
}

/**
 * Realm Helper, the AI message helper, shown as a chatbot chat (pinned at the top of Messages):
 * you say what you want to say, and it writes a message you can copy into a chat. It sees only what you type on this screen, never your chats, and only after you agree
 * to that text going to Groq, the AI service. Each answer is marked "AI answer" and can be
 * reported.
 */
export default function MessageHelper() {
  const s = useStyles(make);
  const { t } = useTheme();
  const router = useRouter();
  const { session } = useSession();
  const me = session.status === "signedIn" ? session.user : null;
  const { consent, agree, takeBack } = useAiConsent(me?.id ?? null);
  // "Details" on the line under the box: what's sent and to whom, and turning it off.
  const [details, setDetails] = useState(false);
  const [message, setMessage] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [left, setLeft] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
  const [reporting, setReporting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [reportPending, setReportPending] = useState(false);
  const [notes, setNotes] = useState<Record<number, Note>>({});
  const insets = useSafeAreaInsets();
  const scroller = useRef<ScrollView>(null);

  async function ask(text?: string) {
    if (pending || consent !== "yes") return;
    const asked = (text ?? message).trim();
    if (!asked) return setNotice("Type what you want to say first.");
    setNotice(null);
    setPending(true);
    try {
      const res = await api<{ answer: string; left: number }>("/helper/write", {
        body: { message: asked },
      });
      setTurns((all) => [...all, { id: Date.now(), asked, answer: res.answer }]);
      setLeft(res.left);
      if (text === undefined) setMessage("");
    } catch (err) {
      setNotice(sayError(err, "write"));
      if (err instanceof ApiError && err.status === 401) router.replace("/sign-in");
    } finally {
      setPending(false);
    }
  }

  async function copy(turn: Turn) {
    try {
      await Clipboard.setStringAsync(turn.answer);
      setCopied(turn.id);
    } catch {
      setNotice("Couldn't copy. Press and hold the answer to select it instead.");
    }
  }

  function openReport(turn: Turn) {
    setReporting(turn.id);
    setReason("");
    setNotes((all) => {
      const rest = { ...all };
      delete rest[turn.id];
      return rest;
    });
  }

  async function report(turn: Turn) {
    if (reportPending) return;
    const why = reason.trim();
    if (!why) {
      setNotes((all) => ({ ...all, [turn.id]: { tone: "danger", text: "Write a short reason." } }));
      return;
    }
    setReportPending(true);
    try {
      await api("/helper/report", { body: { answer: turn.answer, reason: why } });
      setReporting(null);
      setReason("");
      setNotes((all) => ({
        ...all,
        [turn.id]: { tone: "done", text: "Thanks. Your report was sent to Realm." },
      }));
    } catch (err) {
      setNotes((all) => ({ ...all, [turn.id]: { tone: "danger", text: sayError(err, "report") } }));
    } finally {
      setReportPending(false);
    }
  }

  const leave = () => (router.canGoBack() ? router.back() : router.replace("/inbox"));

  if (consent !== "yes" || details) {
    return (
      <AppScreen>
        <TopBar title={HELPER_NAME} />
        {consent === "checking" ? (
          <Loading />
        ) : (
          <AiConsentView
            agreed={consent === "yes"}
            onAgree={() => {
              agree();
              setDetails(false);
            }}
            onDecline={() => {
              takeBack();
              leave();
            }}
          />
        )}
      </AppScreen>
    );
  }

  const send = (text?: string) => {
    ask(text);
  };

  return (
    <AppScreen>
      <TopBar
        title={HELPER_NAME}
        right={
          <Pressable
            onPress={() => setDetails(true)}
            accessibilityRole="button"
            accessibilityLabel="What the helper sends, and turning it off"
            style={s.headIcon}
          >
            <Icon name="ShieldCheck" size={22} color={t.colors.text} />
          </Pressable>
        }
      />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={s.fill}>
        <ScrollView
          ref={scroller}
          contentContainerStyle={s.body}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })}
        >
          <View style={s.intro}>
            <HelperAvatar size={72} />
            <View style={s.introName}>
              <Text style={s.introTitle}>{HELPER_NAME}</Text>
              <AiTag />
            </View>
            <Text style={s.introLine}>
              A chatbot that writes messages for you. It only sees what you type here, never your
              chats.
            </Text>
          </View>
          <BotBubble>
            <Text style={s.text}>
              Hi! Tell me what you want to say and who it's for, and I'll write it. You can copy it
              into any chat.
            </Text>
          </BotBubble>
          {turns.length === 0 ? (
            <View style={s.ideas}>
              {IDEAS.map((idea) => (
                <Pressable
                  key={idea}
                  onPress={() => send(idea)}
                  disabled={pending}
                  accessibilityRole="button"
                  accessibilityLabel={`Try: ${idea}`}
                  style={({ pressed }) => [s.idea, pressed && { opacity: 0.7 }]}
                >
                  <Text style={s.ideaText}>{idea}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          {turns.map((turn) => {
            const note = notes[turn.id];
            const done = note?.tone === "done";
            return (
              <View key={turn.id} style={s.turn}>
                <View style={s.mine}>
                  <Text style={s.mineText}>{turn.asked}</Text>
                </View>
                <BotBubble>
                  <Text style={s.label}>AI answer</Text>
                  <Text style={s.text} selectable>
                    {turn.answer}
                  </Text>
                </BotBubble>
                <View style={s.actions}>
                  <Pill
                    kind="quiet"
                    size="md"
                    label={copied === turn.id ? "Copied" : "Copy"}
                    onPress={() => copy(turn)}
                  />
                  {done || reporting === turn.id ? null : (
                    <Pill kind="quiet" size="md" label="Report" onPress={() => openReport(turn)} />
                  )}
                </View>
                {reporting === turn.id ? (
                  <View style={s.report}>
                    <Field
                      label="Why are you reporting this answer?"
                      hint="A few words, for example: it's rude, or it's wrong."
                      value={reason}
                      onChangeText={setReason}
                      maxLength={MAX_REASON}
                    />
                    <View style={s.actionsRow}>
                      <Pill
                        size="md"
                        label="Send report"
                        pendingLabel="Sending"
                        pending={reportPending}
                        onPress={() => report(turn)}
                      />
                      <Pill
                        kind="quiet"
                        size="md"
                        label="Cancel"
                        onPress={() => setReporting(null)}
                      />
                    </View>
                  </View>
                ) : null}
                {note ? (
                  done ? (
                    <Text style={s.done} accessibilityLiveRegion="polite">
                      {note.text}
                    </Text>
                  ) : (
                    <Notice>{note.text}</Notice>
                  )
                ) : null}
              </View>
            );
          })}
          {pending ? (
            <BotBubble>
              <Typing />
            </BotBubble>
          ) : null}
          {notice ? <Notice>{notice}</Notice> : null}
        </ScrollView>
        <View style={[s.composer, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          <View style={s.inputRow}>
            <TextInput
              value={message}
              onChangeText={setMessage}
              placeholder="Message Realm Helper"
              placeholderTextColor={t.colors.textSoft}
              maxLength={MAX_MESSAGE}
              multiline
              numberOfLines={1}
              style={s.input}
              accessibilityLabel="What do you want to say?"
            />
            <Pressable
              onPress={() => send()}
              disabled={pending || !message.trim()}
              accessibilityRole="button"
              accessibilityLabel="Send to Realm Helper"
              accessibilityState={{ disabled: pending || !message.trim() }}
              style={[s.sendButton, (pending || !message.trim()) && { opacity: 0.4 }]}
            >
              <Icon name="ArrowUpBold" size={20} color="#ffffff" />
            </Pressable>
          </View>
          <Text style={s.small}>
            Goes to Groq, an AI service. It can be wrong.
            {left !== null ? ` ${left} left today.` : ""}
          </Text>
        </View>
      </KeyboardAvoidingView>
    </AppScreen>
  );
}

/** Ideas to tap before the first message, so people see what the helper is for. */
const IDEAS = [
  "Say happy birthday to my best friend",
  "Ask the group to move plans to Friday, politely",
  "Say sorry I missed the call",
];

/** The helper's side of the chat: its picture next to a bubble. */
function BotBubble({ children }: { children: ReactNode }) {
  const s = useStyles(make);
  return (
    <View style={s.botRow}>
      <HelperAvatar size={30} />
      <View style={s.bot}>{children}</View>
    </View>
  );
}

/** Three dots while the helper writes. Still when the phone asks for less motion. */
function Typing() {
  const s = useStyles(make);
  const dots = useRef([0, 1, 2].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    let stopped = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((reduce) => {
        if (reduce || stopped) return;
        loop = Animated.loop(
          Animated.stagger(
            160,
            dots.map((d) =>
              Animated.sequence([
                Animated.timing(d, { toValue: 1, duration: 280, useNativeDriver: true }),
                Animated.timing(d, { toValue: 0.3, duration: 280, useNativeDriver: true }),
              ]),
            ),
          ),
        );
        loop.start();
      })
      .catch(() => {});
    return () => {
      stopped = true;
      loop?.stop();
    };
  }, [dots]);
  return (
    <View
      style={s.typing}
      accessibilityLabel="Realm Helper is writing"
      accessibilityLiveRegion="polite"
    >
      {dots.map((d, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: three fixed dots
        <Animated.View key={i} style={[s.typingDot, { opacity: d }]} />
      ))}
    </View>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    headIcon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    body: { paddingHorizontal: 16, paddingTop: 20, paddingBottom: 24, gap: 14 },
    intro: { alignItems: "center", gap: 8, paddingBottom: 10 },
    introName: { flexDirection: "row", alignItems: "center", gap: 6 },
    introTitle: {
      fontFamily: t.fonts.displayBold,
      fontSize: 20 * t.textScale,
      color: t.colors.text,
    },
    introLine: {
      maxWidth: 320,
      textAlign: "center",
      fontFamily: t.fonts.body,
      fontSize: 14 * t.textScale,
      lineHeight: 20 * t.textScale,
      color: t.colors.textSoft,
    },
    botRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, maxWidth: "88%" },
    bot: {
      flexShrink: 1,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 20,
      borderBottomLeftRadius: 6,
      backgroundColor: t.colors.surfaceRaised,
      gap: 4,
    },
    mine: {
      alignSelf: "flex-end",
      maxWidth: "80%",
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 20,
      borderBottomRightRadius: 6,
      backgroundColor: t.colors.accent,
    },
    mineText: {
      fontFamily: t.fonts.body,
      fontSize: 16 * t.textScale,
      lineHeight: 22 * t.textScale,
      color: t.colors.onAccent,
    },
    ideas: { gap: 8, paddingLeft: 38 },
    idea: {
      alignSelf: "flex-start",
      paddingHorizontal: 14,
      minHeight: 40,
      justifyContent: "center",
      borderRadius: 999,
      borderWidth: 1.5,
      borderColor: t.colors.borderStrong,
    },
    ideaText: { fontFamily: t.fonts.bold, fontSize: 14 * t.textScale, color: t.colors.text },
    turn: { gap: 8 },
    label: {
      fontFamily: t.fonts.bold,
      fontSize: 11.5 * t.textScale,
      letterSpacing: 0.4,
      color: t.colors.accent,
    },
    text: {
      fontFamily: t.fonts.body,
      fontSize: 16 * t.textScale,
      lineHeight: 22 * t.textScale,
      color: t.colors.text,
    },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingLeft: 38 },
    actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    report: { gap: 10, paddingLeft: 38 },
    done: {
      paddingLeft: 38,
      fontFamily: t.fonts.body,
      fontSize: 14 * t.textScale,
      color: t.colors.textSoft,
    },
    typing: { flexDirection: "row", gap: 5, paddingVertical: 6 },
    typingDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: t.colors.textSoft },
    composer: {
      paddingHorizontal: 12,
      paddingTop: 8,
      gap: 6,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.colors.border,
      backgroundColor: t.colors.bg,
    },
    inputRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingLeft: 16,
      paddingRight: 5,
      paddingVertical: 5,
      borderRadius: 24,
      borderWidth: 1,
      borderColor: t.colors.borderStrong,
      backgroundColor: t.colors.surface,
    },
    input: {
      flex: 1,
      minHeight: 24,
      maxHeight: 120,
      paddingVertical: 8,
      fontFamily: t.fonts.body,
      fontSize: 16 * t.textScale,
      color: t.colors.text,
    },
    sendButton: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "#ff6a5c",
    },
    small: {
      textAlign: "center",
      fontFamily: t.fonts.body,
      fontSize: 12 * t.textScale,
      color: t.colors.textSoft,
    },
  });
