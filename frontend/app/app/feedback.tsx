import type { FeedbackKind, FeedbackReceipt } from "@realm/contracts";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { openPrivacy } from "@/ai-consent";
import { Icon } from "@/icon";
import { leave } from "@/leave";
import { ApiError, api } from "@/server";
import { AppScreen, TopBar } from "@/social/screen";
import { type NativeTheme, useStyles, useTheme } from "@/theme";
import { Field, Notice, Pill, TextLink } from "@/ui";

const KINDS: { id: FeedbackKind; label: string; line: string }[] = [
  {
    id: "child_safety",
    label: "Child safety concern",
    line: "Something that puts someone under 18 at risk",
  },
  { id: "problem", label: "Something isn't working", line: "A bug, or a screen that looks wrong" },
  { id: "idea", label: "An idea", line: "Something you'd like Realm to do" },
  { id: "other", label: "Something else", line: "Anything you want to tell us" },
];

/**
 * Send feedback to Realm without leaving the app, child safety concerns included (Google Play's
 * Child Safety Standards ask for this). `?kind=child_safety` opens it with that choice made.
 */
export default function Feedback() {
  const { t } = useTheme();
  const s = useStyles(make);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ kind?: string }>();
  const [kind, setKind] = useState<FeedbackKind | null>(
    KINDS.find((k) => k.id === params.kind)?.id ?? null,
  );
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const childSafety = kind === "child_safety";

  async function send() {
    if (!kind) return setNotice("Pick what it's about.");
    if (message.trim().length < 5) return setNotice("Write a few words about it.");
    setNotice(null);
    setPending(true);
    try {
      await api<FeedbackReceipt>("/feedback", { body: { kind, message: message.trim() } });
      setSent(true);
    } catch (err) {
      setNotice(
        err instanceof ApiError
          ? err.message
          : "Couldn't send it. Check your connection and try again.",
      );
    } finally {
      setPending(false);
    }
  }

  if (sent) {
    return (
      <AppScreen>
        <TopBar title="Feedback sent" />
        <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 24 }]}>
          <View style={s.doneMark}>
            <Icon name="CheckCircleFill" size={30} color={t.colors.success} />
          </View>
          <Text style={s.title} accessibilityRole="header">
            Thanks for telling us.
          </Text>
          <Text style={s.lead}>
            {childSafety
              ? "Your message went straight to the people running Realm. Child safety comes first in their list."
              : "Your message went to the people running Realm."}
          </Text>
          {childSafety ? (
            <Text style={s.lead}>
              If a child is in danger right now, call your local emergency number.
            </Text>
          ) : null}
          <View style={s.send}>
            <Pill label="Done" onPress={() => leave(router)} />
          </View>
        </ScrollView>
      </AppScreen>
    );
  }

  return (
    <AppScreen>
      <TopBar title="Send feedback" />
      <KeyboardAvoidingView behavior="padding" style={s.fill}>
        <ScrollView
          contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 24 }]}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={s.title} accessibilityRole="header">
            What's it about?
          </Text>
          <View style={s.kinds} accessibilityRole="radiogroup">
            {KINDS.map((k) => {
              const on = kind === k.id;
              return (
                <Pressable
                  key={k.id}
                  onPress={() => {
                    setKind(k.id);
                    setNotice(null);
                  }}
                  accessibilityRole="radio"
                  accessibilityLabel={`${k.label}. ${k.line}`}
                  accessibilityState={{ checked: on }}
                  style={({ pressed }) => [s.kind, on && s.kindOn, pressed && s.pressed]}
                >
                  <View style={[s.radio, on && s.radioOn]}>
                    {on ? <View style={s.radioDot} /> : null}
                  </View>
                  <View style={s.fill}>
                    <Text style={s.kindText}>{k.label}</Text>
                    <Text style={s.kindLine}>{k.line}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
          {childSafety ? (
            <View style={s.urgent}>
              <Text style={s.urgentText}>
                If a child is in danger right now, call your local emergency number first.
              </Text>
              <TextLink
                label="Read our child safety standards"
                onPress={() => openPrivacy("/child-safety")}
              />
            </View>
          ) : null}
          <Field
            label="Your message"
            hint={
              childSafety
                ? "Say what happened and where: a username, or which chat or post. Don't copy the material itself."
                : "What happened, or what you'd like. Leave out passwords and codes."
            }
            value={message}
            onChangeText={(v) => {
              setMessage(v);
              setNotice(null);
            }}
            multiline
            maxLength={2000}
            style={s.message}
          />
          <View style={s.send}>
            {notice ? <Notice>{notice}</Notice> : null}
            <Pill label="Send feedback" pendingLabel="Sending" pending={pending} onPress={send} />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </AppScreen>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    body: { padding: 20, gap: 4 },
    title: {
      fontFamily: t.fonts.displayBold,
      fontSize: 24 * t.textScale,
      lineHeight: 29 * t.textScale,
      color: t.colors.text,
      letterSpacing: -0.3,
    },
    lead: {
      fontFamily: t.fonts.body,
      fontSize: 16 * t.textScale,
      lineHeight: 24 * t.textScale,
      color: t.colors.textSoft,
      marginTop: 6,
    },
    kinds: { marginTop: 16, marginBottom: 22, gap: 8 },
    kind: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 64,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: t.colors.border,
    },
    kindOn: { borderColor: t.colors.text, backgroundColor: t.colors.surfaceRaised },
    pressed: { backgroundColor: t.colors.surfaceRaised },
    kindText: { fontFamily: t.fonts.bold, fontSize: 15.5 * t.textScale, color: t.colors.text },
    kindLine: {
      fontFamily: t.fonts.body,
      fontSize: 14 * t.textScale,
      lineHeight: 20 * t.textScale,
      color: t.colors.textSoft,
    },
    radio: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 2,
      borderColor: t.colors.borderStrong,
      alignItems: "center",
      justifyContent: "center",
    },
    radioOn: { borderColor: t.colors.text },
    radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: t.colors.text },
    urgent: { marginBottom: 18, gap: 4 },
    urgentText: {
      fontFamily: t.fonts.bold,
      fontSize: 15.5 * t.textScale,
      lineHeight: 22 * t.textScale,
      color: t.colors.text,
    },
    message: { minHeight: 130, textAlignVertical: "top", paddingTop: 14 },
    send: { marginTop: 24, gap: 14 },
    doneMark: {
      width: 56,
      height: 56,
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: t.colors.surfaceRaised,
      marginBottom: 14,
    },
  });
