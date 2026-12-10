import type { BanNotice, MyWarning } from "@realm/contracts";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { alert } from "./alert";
import { ApiError, api } from "./server";
import { useSession } from "./session";
import { type NativeTheme, useStyles } from "./theme";
import { Field, Lead, Pill, TextLink, Title } from "./ui";

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

/** What the server says about a ban, when that's why the sign-in was refused. */
export function banFrom(err: unknown): BanNotice | null {
  if (!(err instanceof ApiError) || err.code !== "ACCOUNT_SUSPENDED") return null;
  return (err.details as { ban?: BanNotice } | undefined)?.ban ?? null;
}

/** Signing in to a banned account: what it's for, how long, and one appeal. */
export function BanPanel({ ban, onBack }: { ban: BanNotice; onBack: () => void }) {
  const s = useStyles(make);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(ban.appeal === "pending");

  async function send() {
    if (pending) return;
    if (text.trim().length < 10) return setError("Tell us a little more.");
    setPending(true);
    setError(undefined);
    try {
      await api("/auth/appeal", { body: { token: ban.appealToken, text: text.trim() } });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't send. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <View style={s.wrap}>
      <Title size={32}>
        {ban.deletesAt
          ? "This account will be deleted"
          : ban.until
            ? "This account is banned for now"
            : "This account is banned"}
      </Title>
      <View style={s.why}>
        <Text style={s.rule}>{ban.rule}</Text>
        {ban.message ? <Text style={s.text}>{ban.message}</Text> : null}
      </View>
      <Lead>
        {ban.deletesAt
          ? `Everything on it is deleted on ${day(ban.deletesAt)}.`
          : ban.until
            ? `You can sign in again on ${day(ban.until)}. Nothing was deleted.`
            : "There's no end date. Nothing was deleted."}
      </Lead>
      {sent ? (
        <Text style={s.strong} accessibilityLiveRegion="polite">
          We have your appeal. We'll email you when someone has looked at it.
        </Text>
      ) : ban.appeal === "rejected" ? (
        <Text style={s.text}>
          We looked at your appeal, and the decision stays.{ban.answer ? ` ${ban.answer}` : ""}
        </Text>
      ) : ban.appealToken ? (
        <View style={s.form}>
          <Field
            label="Think it's a mistake? Tell us why"
            hint="You can appeal once."
            value={text}
            onChangeText={setText}
            error={error}
            multiline
            maxLength={1000}
            style={s.area}
          />
          <Pill label="Send appeal" pendingLabel="Sending" pending={pending} onPress={send} />
        </View>
      ) : null}
      <TextLink label="Sign in to another account" onPress={onBack} />
    </View>
  );
}

/** Warnings from Realm's staff, shown once each when you open the app. */
export function Warnings() {
  const { session } = useSession();
  const meId = session.status === "signedIn" ? session.user.id : null;
  useEffect(() => {
    if (!meId) return;
    let gone = false;
    const show = ([w, ...rest]: MyWarning[]) => {
      if (!w || gone) return;
      alert(
        "You got a warning",
        `${w.rule}.${w.message ? ` ${w.message}` : ""} If it happens again, your account may be banned.`,
        [
          {
            text: "I understand",
            style: "cancel",
            onPress: () => {
              // Not marked as seen if this fails, so it comes back next time.
              api(`/users/@me/warnings/${w.id}/seen`, { method: "POST" }).catch(() => {});
              setTimeout(() => show(rest), 400);
            },
          },
        ],
      );
    };
    const timer = setTimeout(() => {
      api<{ items: MyWarning[] }>("/users/@me/warnings")
        .then((r) => show(r.items))
        .catch(() => {});
    }, 1500);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [meId]);
  return null;
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    wrap: { marginTop: 28, gap: 20 },
    why: {
      gap: 6,
      padding: 18,
      borderRadius: 18,
      backgroundColor: t.colors.surface,
      borderWidth: 1.5,
      borderColor: t.colors.dangerLine,
    },
    rule: { fontFamily: t.fonts.bold, fontSize: 18 * t.textScale, color: t.colors.text },
    strong: {
      fontFamily: t.fonts.bold,
      fontSize: 17 * t.textScale,
      lineHeight: 24 * t.textScale,
      color: t.colors.text,
    },
    text: {
      fontFamily: t.fonts.body,
      fontSize: 16 * t.textScale,
      lineHeight: 23 * t.textScale,
      color: t.colors.textSoft,
    },
    form: { gap: 18 },
    area: { minHeight: 120, paddingTop: 14, textAlignVertical: "top" },
  });
