import * as Linking from "expo-linking";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { alert } from "./alert";
import { Icon } from "./icon";
import type { IconName } from "./icon-paths";
import { remember } from "./remember";
import { webOrigin } from "./server";
import { type NativeTheme, useStyles, useTheme } from "./theme";
import { Pill, TextLink, Title } from "./ui";

/**
 * Permission for the AI message helper. Nothing is sent to the AI service until the person says
 * yes here, and they can take it back any time. Kept on this device, per account. Raise the
 * version when what is sent, or who it's sent to, changes: everyone is then asked again.
 */
const keyFor = (userId: string) => `ai-helper-consent.v1.${userId}`;

export type AiConsent = "checking" | "ask" | "yes";

export function useAiConsent(userId: string | null) {
  const [consent, setConsent] = useState<AiConsent>("checking");

  useEffect(() => {
    let live = true;
    setConsent("checking");
    if (!userId) return;
    void remember.get(keyFor(userId)).then((v) => {
      if (live) setConsent(v === "yes" ? "yes" : "ask");
    });
    return () => {
      live = false;
    };
  }, [userId]);

  return {
    consent,
    agree() {
      setConsent("yes");
      if (userId) void remember.set(keyFor(userId), "yes");
    },
    takeBack() {
      setConsent("ask");
      if (userId) void remember.del(keyFor(userId));
    },
  };
}

const FACTS: { icon: IconName; title: string; line: string }[] = [
  {
    icon: "PaperPlaneTilt",
    title: "What you type here is sent to Groq",
    line: "Groq runs the AI that writes your message. Realm doesn't keep what you type.",
  },
  {
    icon: "Lock",
    title: "Your chats are never sent",
    line: "Not your messages, name, email or contacts either.",
  },
  {
    icon: "EyeSlash",
    title: "Leave out secrets",
    line: "No passwords, bank details or private facts about other people.",
  },
];

export function openPrivacy(path = "/privacy") {
  const web = webOrigin();
  const failed = () => alert("Couldn't open the page", "You can read it at tomyrealm.com/privacy.");
  if (!web) return failed();
  Linking.openURL(`${web}${path}`).catch(failed);
}

/** What the helper sends and to whom, with the choice: shown before first use, and from Details. */
export function AiConsentView({
  agreed,
  onAgree,
  onDecline,
}: {
  /** Already said yes, and looking again: the buttons keep it on or turn it off. */
  agreed: boolean;
  onAgree: () => void;
  onDecline: () => void;
}) {
  const { t, accent } = useTheme();
  const s = useStyles(make);
  const insets = useSafeAreaInsets();
  return (
    <View style={s.fill}>
      <ScrollView contentContainerStyle={s.body}>
        <Icon name="SparkleFill" size={36} color={accent} />
        <View style={s.head}>
          <Title size={34}>AI writes it. You decide.</Title>
        </View>
        <View style={s.facts}>
          {FACTS.map((f) => (
            <View key={f.title} style={s.fact}>
              <View style={s.mark}>
                <Icon name={f.icon} size={22} color={t.colors.text} />
              </View>
              <View style={s.fill}>
                <Text style={s.title}>{f.title}</Text>
                <Text style={s.line}>{f.line}</Text>
              </View>
            </View>
          ))}
        </View>
        <TextLink
          label="Read the privacy policy"
          onPress={() => openPrivacy("/privacy#message-helper")}
        />
      </ScrollView>
      <View style={[s.foot, { paddingBottom: insets.bottom + 16 }]}>
        <Pill label={agreed ? "Keep it on" : "Agree and continue"} onPress={onAgree} />
        <Pill kind="quiet" label={agreed ? "Turn it off" : "Not now"} onPress={onDecline} />
      </View>
    </View>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    body: { paddingHorizontal: 24, paddingTop: 24, paddingBottom: 24 },
    head: { marginTop: 18 },
    facts: { marginTop: 32, marginBottom: 20, gap: 24 },
    fact: { flexDirection: "row", gap: 16 },
    mark: {
      width: 44,
      height: 44,
      borderRadius: 14,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: t.colors.surfaceRaised,
    },
    title: { fontFamily: t.fonts.bold, fontSize: 16.5 * t.textScale, color: t.colors.text },
    line: {
      fontFamily: t.fonts.body,
      fontSize: 15 * t.textScale,
      lineHeight: 22 * t.textScale,
      color: t.colors.textSoft,
      marginTop: 3,
    },
    foot: { paddingHorizontal: 24, paddingTop: 12, gap: 4 },
  });
