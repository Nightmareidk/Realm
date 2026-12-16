"use client";

import { useEffect, useState } from "react";
import { TextField } from "@/components/form";
import { textLink } from "@/components/pill";
import { waitFor } from "@/features/auth/wait";
import { ApiError, api } from "@/lib/api";

/** Seconds before another confirm code can be asked for. */
const RESEND_WAIT = 30;

/**
 * Steps that can't be undone (taking a break, deleting the account, turning off two-step
 * sign-in, new backup codes) are confirmed with a 4-digit code sent to the account's email.
 * while passwords are hidden (PASSWORDS_ON). The box for the code and the "Email me a code" button.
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
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [wait, setWait] = useState(0);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const send = async () => {
    if (sending || wait > 0) return;
    setSending(true);
    setProblem("");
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
  };

  return (
    <div>
      <TextField
        label="4-digit code from your email"
        hint={
          sent
            ? "Sent. It works once, for 10 minutes. Check spam if it's not there."
            : "We'll email you a code to confirm it's you."
        }
        name="emailCode"
        autoComplete="one-time-code"
        inputMode="numeric"
        maxLength={4}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 4))}
        error={error || problem || undefined}
      />
      <p className="mt-3 text-[0.95rem]">
        <button
          type="button"
          className={textLink}
          disabled={sending || wait > 0}
          onClick={() => void send()}
        >
          {sending
            ? "Sending…"
            : wait > 0
              ? `Send a new code in ${wait}s`
              : sent
                ? "Send a new code"
                : "Email me a code"}
        </button>
      </p>
    </div>
  );
}
