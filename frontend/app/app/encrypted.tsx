import { useRouter } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ConfirmCodeField } from "@/confirm-code";
import { takeOverE2ee, useE2eeStatus } from "@/e2ee";
import { Icon } from "@/icon";
import { confirmProblem, confirmWith, PASSWORDS_ON } from "@/passwords";
import { ApiError } from "@/server";
import { useSession } from "@/session";
import { AppScreen, TopBar } from "@/social/screen";
import { type NativeTheme, useStyles, useTheme } from "@/theme";
import { Field, Notice, Pill } from "@/ui";

const FACTS = [
  ["DeviceMobile", "New encrypted messages arrive on this phone, and stop on your old one."],
  [
    "Archive",
    "Old encrypted messages can't come along. They were only ever saved on your old phone.",
  ],
  [
    "ShieldCheck",
    "Your friends see that your security code changed, so they know it's a new phone.",
  ],
] as const;

/**
 * Encrypted chats on a new phone (or after installing Realm again). The keys live on one phone
 * and nowhere else, so a new one makes new keys, confirmed with the password or an emailed code.
 */
export default function EncryptedOnThisPhone() {
  const { t } = useTheme();
  const s = useStyles(make);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { session } = useSession();
  const status = useE2eeStatus();
  const twoStep = session.status === "signedIn" && session.user.twoStep;
  const [password, setPassword] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [code, setCode] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const close = () => (router.canGoBack() ? router.back() : router.replace("/inbox"));

  async function submit() {
    if (pending) return;
    const missing = confirmProblem(password, emailCode);
    if (missing) {
      setNotice(missing);
      return;
    }
    setPending(true);
    setNotice(null);
    try {
      await takeOverE2ee({
        ...confirmWith(password, emailCode),
        code: code.trim() || undefined,
      });
      close();
    } catch (err) {
      setNotice(
        err instanceof ApiError && err.code === "MFA_REQUIRED"
          ? "Enter the code from your authenticator app too."
          : err instanceof ApiError
            ? err.message
            : "Something went wrong. Try again.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <AppScreen>
      <TopBar title="Encrypted chats" />
      <KeyboardAvoidingView behavior="padding" style={s.fill}>
        <ScrollView
          contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 24 }]}
          keyboardShouldPersistTaps="handled"
        >
          {status === "ready" ? (
            <>
              <Text style={s.title}>This phone is set up</Text>
              <Text style={s.line}>Your encrypted chats open here.</Text>
              <Pill label="Done" onPress={close} />
            </>
          ) : status === "needs-approval" || status === "unavailable" || pending ? (
            <>
              <Text style={s.title}>Use encrypted chats on this phone</Text>
              <View style={s.facts}>
                {FACTS.map(([icon, f]) => (
                  <View key={f} style={s.fact}>
                    <Icon name={icon} size={18} color={t.colors.textSoft} />
                    <Text style={[s.line, s.fill]}>{f}</Text>
                  </View>
                ))}
              </View>
              {notice ? <Notice>{notice}</Notice> : null}
              {PASSWORDS_ON ? (
                <Field
                  label="Password"
                  value={password}
                  onChangeText={setPassword}
                  secret
                  autoCapitalize="none"
                  autoComplete="current-password"
                />
              ) : (
                <ConfirmCodeField value={emailCode} onChange={setEmailCode} />
              )}
              {twoStep ? (
                <Field
                  label="Code from your authenticator app"
                  value={code}
                  onChangeText={setCode}
                  autoCapitalize="none"
                  autoComplete="one-time-code"
                />
              ) : null}
              <Pill
                label="Use this phone"
                pending={pending}
                pendingLabel="Setting up"
                onPress={submit}
              />
              <Pill kind="quiet" label="Not now" onPress={close} />
            </>
          ) : (
            <Text style={s.line}>
              {status === "off"
                ? "Encrypted chats aren't switched on yet."
                : "Getting this phone ready. Check that you're online."}
            </Text>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </AppScreen>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    body: { padding: 20, gap: 16 },
    title: { fontFamily: t.fonts.displayBold, fontSize: 24 * t.textScale, color: t.colors.text },
    line: {
      fontFamily: t.fonts.body,
      fontSize: 15 * t.textScale,
      lineHeight: 22 * t.textScale,
      color: t.colors.textSoft,
    },
    facts: { gap: 12, marginBottom: 4 },
    fact: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  });
