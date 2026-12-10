"use client";

import type { BanNotice } from "@realm/contracts";
import { type FormEvent, useId, useState } from "react";
import { FieldError, SubmitButton } from "@/components/form";
import { ApiError, api } from "@/lib/api";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "long" });

/** Signing in to a banned account: what it's for, how long, and one appeal. */
export function BanPanel({ ban }: { ban: BanNotice }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(ban.appeal === "pending");
  const id = useId();
  const send = async (e: FormEvent) => {
    e.preventDefault();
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
  };
  return (
    <div className="rounded-2xl border-[1.5px] border-danger-line bg-surface p-5" role="alert">
      <h2 className="font-display text-[1.25rem] font-bold text-fg">
        {ban.deletesAt
          ? "This account will be deleted"
          : ban.until
            ? "This account is banned for now"
            : "This account is banned"}
      </h2>
      <p className="mt-2 text-fg">
        <span className="font-bold">Why:</span> {ban.rule}.
      </p>
      {ban.message && <p className="mt-2 text-fg [overflow-wrap:anywhere]">{ban.message}</p>}
      <p className="mt-2 text-fg-soft">
        {ban.deletesAt
          ? `Everything on it is deleted on ${day(ban.deletesAt)}.`
          : ban.until
            ? `You can sign in again on ${day(ban.until)}. Nothing was deleted.`
            : "There's no end date. Nothing was deleted."}
      </p>
      {sent ? (
        <p className="mt-4 font-bold text-fg" role="status">
          We have your appeal. We'll email you when someone has looked at it.
        </p>
      ) : ban.appeal === "rejected" ? (
        <p className="mt-4 text-fg-soft">
          We looked at your appeal, and the decision stays.{ban.answer ? ` ${ban.answer}` : ""}
        </p>
      ) : ban.appealToken ? (
        <form onSubmit={send} className="mt-5" noValidate>
          <label htmlFor={id} className="block font-bold text-fg">
            Think it's a mistake? Tell us why
          </label>
          <p className="mt-0.5 text-[0.92rem] text-fg-soft">You can appeal once.</p>
          <textarea
            id={id}
            rows={4}
            maxLength={1000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            className="mt-2 block w-full rounded-input border-[1.5px] border-line-strong bg-base/70 px-4 py-3 text-fg focus-visible:border-accent focus-visible:outline-none"
          />
          <FieldError id={`${id}-error`}>{error}</FieldError>
          <SubmitButton pending={pending} pendingLabel="Sending" className="mt-4 w-full">
            Send appeal
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}
