import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { AiConsentView, useAiConsent } from "@/ai-consent";
import { Icon } from "@/icon";
import { ApiError, api } from "@/server";
import { useSession } from "@/session";
import { AppScreen, Loading, TopBar } from "@/social/screen";
import { type NativeTheme, useStyles, useTheme } from "@/theme";
import { Field, Lead, Notice, Pill } from "@/ui";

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
 * The AI message helper: you say what you want to say, and it writes a message you can copy into
 * a chat. It sees only what you type on this screen, never your chats, and only after you agree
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

  async function ask() {
    if (pending || consent !== "yes") return;
    const asked = message.trim();
    if (!asked) return setNotice("Type what you want to say first.");
    setNotice(null);
    setPending(true);
    try {
      const res = await api<{ answer: string; left: number }>("/helper/write", {
        body: { message: asked },
      });
      setTurns((all) => [{ id: Date.now(), asked, answer: res.answer }, ...all]);
      setLeft(res.left);
      setMessage("");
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
        <TopBar title="Message helper" />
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

  return (
    <AppScreen>
      <TopBar title="Message helper" />
      <KeyboardAvoidingView behavior="padding" style={s.fill}>
        <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
          <Lead>Say what you want to say, and get a ready message to send. 20 a day.</Lead>
          <View style={s.form}>
            {notice ? <Notice>{notice}</Notice> : null}
            <Field
              label="What do you want to say?"
              hint="For example: ask the group to move the meeting to Friday, politely."
              value={message}
              onChangeText={setMessage}
              maxLength={MAX_MESSAGE}
              multiline
              style={s.box}
            />
            <Pressable
              onPress={() => setDetails(true)}
              accessibilityRole="button"
              accessibilityLabel="Your text goes to Groq, an AI service. Details"
              style={({ pressed }) => [s.sent, pressed && { opacity: 0.7 }]}
            >
              <Icon name="ShieldCheck" size={18} color={t.colors.textSoft} />
              <Text style={s.sentText}>
                Your text goes to Groq, an AI service. <Text style={s.sentLink}>Details</Text>
              </Text>
            </Pressable>
            <Pill label="Write it for me" pendingLabel="Writing" pending={pending} onPress={ask} />
            {left !== null ? (
              <Text style={s.left}>
                {left === 1 ? "1 message left today" : `${left} messages left today`}
              </Text>
            ) : null}
          </View>
          <View style={s.list}>
            {turns.map((turn) => {
              const note = notes[turn.id];
              const done = note?.tone === "done";
              return (
                <View key={turn.id} style={s.turn}>
                  <Text style={s.asked}>{turn.asked}</Text>
                  <View style={s.answer}>
                    <Text style={s.label}>AI answer</Text>
                    <Text style={s.text} selectable>
                      {turn.answer}
                    </Text>
                    <View style={s.actions}>
                      <Pill
                        kind="quiet"
                        size="md"
                        label={copied === turn.id ? "Copied" : "Copy"}
                        onPress={() => copy(turn)}
                      />
                      {done || reporting === turn.id ? null : (
                        <Pill
                          kind="quiet"
                          size="md"
                          label="Report"
                          onPress={() => openReport(turn)}
                        />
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
                        <View style={s.actions}>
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
                </View>
              );
            })}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </AppScreen>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    body: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 40, gap: 4 },
    form: { marginTop: 20, gap: 14 },
    box: { minHeight: 120, paddingVertical: 14, textAlignVertical: "top" },
    sent: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
    sentText: {
      flex: 1,
      fontFamily: t.fonts.body,
      fontSize: 14 * t.textScale,
      lineHeight: 20 * t.textScale,
      color: t.colors.textSoft,
    },
    sentLink: { fontFamily: t.fonts.bold, color: t.colors.text },
    left: { fontFamily: t.fonts.body, fontSize: 14 * t.textScale, color: t.colors.textSoft },
    list: { marginTop: 24, gap: 18 },
    turn: { gap: 8 },
    asked: {
      alignSelf: "flex-end",
      maxWidth: "85%",
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 18,
      backgroundColor: t.colors.surfaceRaised,
      fontFamily: t.fonts.body,
      fontSize: 15 * t.textScale,
      color: t.colors.textSoft,
    },
    answer: {
      padding: 14,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: t.colors.border,
      backgroundColor: t.colors.surface,
      gap: 6,
    },
    label: {
      fontFamily: t.fonts.bold,
      fontSize: 12 * t.textScale,
      letterSpacing: 0.4,
      color: t.colors.accent,
    },
    text: { fontFamily: t.fonts.body, fontSize: 16 * t.textScale, color: t.colors.text },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    report: { gap: 10, marginTop: 4 },
    done: { fontFamily: t.fonts.body, fontSize: 14 * t.textScale, color: t.colors.textSoft },
  });
