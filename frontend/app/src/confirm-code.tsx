import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ApiError, api, waitFor } from "@/server";
import { type NativeTheme, useStyles } from "@/theme";
import { Field, TextLink } from "@/ui";

/** Seconds before another confirm code can be asked for. */
const RESEND_WAIT = 30;

/**
 * Steps that can't be undone (leaving Realm, turning off two-step sign-in, a new phone for
 * encrypted chats) are confirmed with a 4-digit code sent to the account's email while passwords
 * are off (PASSWORDS_ON). This is the "Email me a code" link and the box for the code.
 */
export function ConfirmCodeField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (code: string) => void;
  error?: string;
}) {
  const s = useStyles(make);
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [wait, setWait] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function send() {
    if (sending || wait > 0) return;
    setSending(true);
    setProblem(null);
    try {
      await api("/users/@me/confirm-code", { method: "POST" });
      setSent(true);
      onChange("");
      setWait(RESEND_WAIT);
    } catch (err) {
      setProblem(
        err instanceof ApiError && err.code === "RATE_LIMITED"
          ? `Too many codes asked for. ${waitFor(err.retryAfter)} and try again.`
          : err instanceof ApiError
            ? err.message
            : "Couldn't send the code. Try again.",
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <View style={s.wrap}>
      <Field
        label="4-digit code from your email"
        hint={
          sent
            ? "Sent. It works once, for 10 minutes. Check spam if it's not there."
            : "We'll email you a code to confirm it's you."
        }
        value={value}
        onChangeText={(v) => onChange(v.replace(/\D/g, "").slice(0, 4))}
        error={error ?? problem ?? undefined}
        keyboardType="number-pad"
        maxLength={4}
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
      />
      <TextLink
        label={
          sending
            ? "Sending…"
            : wait > 0
              ? `Send a new code in ${wait}s`
              : sent
                ? "Send a new code"
                : "Email me a code"
        }
        onPress={send}
      />
    </View>
  );
}

const make = (_t: NativeTheme) =>
  StyleSheet.create({
    wrap: { gap: 8, alignItems: "stretch" },
  });
