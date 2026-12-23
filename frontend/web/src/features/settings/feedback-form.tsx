"use client";

import type { FeedbackKind, FeedbackReceipt } from "@realm/contracts";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { FormNotice, hintClass, labelClass, SubmitButton } from "@/components/form";
import { ApiError, api } from "@/lib/api";

const KINDS: { id: FeedbackKind; label: string; line: string }[] = [
  {
    id: "child_safety",
    label: "Child safety concern",
    line: "Something that puts someone under 18 at risk",
  },
  { id: "problem", label: "Something isn't working", line: "A bug, or a page that looks wrong" },
  { id: "idea", label: "An idea", line: "Something you'd like Realm to do" },
  { id: "other", label: "Something else", line: "Anything you want to tell us" },
];

/** Write to Realm. Child safety concerns come first in the staff's list and alert a person. */
export function FeedbackForm() {
  const [kind, setKind] = useState<FeedbackKind | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const childSafety = kind === "child_safety";

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    if (!kind) return setNotice({ tone: "error", text: "Pick what it's about." });
    if (message.trim().length < 5) {
      return setNotice({ tone: "error", text: "Write a few words about it." });
    }
    setPending(true);
    setNotice(null);
    try {
      await api<FeedbackReceipt>("/feedback", { body: { kind, message: message.trim() } });
      setNotice({
        tone: "success",
        text: childSafety
          ? "Thanks for telling us. Your message went straight to the people running Realm."
          : "Thanks for telling us. Your message went to the people running Realm.",
      });
      setKind(null);
      setMessage("");
    } catch (err) {
      setNotice({
        tone: "error",
        text: err instanceof ApiError ? err.message : "Couldn't send it. Try again.",
      });
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={send} className="space-y-5" noValidate>
      <fieldset>
        <legend className={labelClass}>What's it about?</legend>
        <div className="space-y-2">
          {KINDS.map((k) => (
            <label
              key={k.id}
              className="flex min-h-14 cursor-pointer items-center gap-3 rounded-input border-[1.5px] border-line-strong px-4 py-2.5 transition-colors duration-150 hover:bg-fg/4 has-checked:border-fg has-checked:bg-fg/8 has-focus-visible:outline-2 has-focus-visible:outline-accent"
            >
              <input
                type="radio"
                name="kind"
                value={k.id}
                checked={kind === k.id}
                onChange={() => {
                  setKind(k.id);
                  setNotice(null);
                }}
                className="size-5 shrink-0 accent-[var(--r-text)] outline-none"
              />
              <span>
                <span className="block font-bold text-fg">{k.label}</span>
                <span className="block text-[0.92rem] text-fg-soft">{k.line}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {childSafety && (
        <p className="text-fg">
          <strong>
            If a child is in danger right now, call your local emergency number first.
          </strong>{" "}
          <Link href="/child-safety" className="underline underline-offset-4">
            Read our child safety standards
          </Link>
        </p>
      )}
      <div>
        <label htmlFor="feedback-message" className={labelClass}>
          Your message
        </label>
        <p id="feedback-hint" className={hintClass}>
          {childSafety
            ? "Say what happened and where: a username, or which chat or post. Don't copy the material itself."
            : "What happened, or what you'd like. Leave out passwords and codes."}
        </p>
        <textarea
          id="feedback-message"
          aria-describedby="feedback-hint"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={2000}
          rows={6}
          className="w-full resize-y rounded-input border-[1.5px] border-line-strong bg-base/70 px-4 py-3 text-fg focus-visible:border-accent focus-visible:outline-none"
        />
      </div>
      {notice && <FormNotice tone={notice.tone}>{notice.text}</FormNotice>}
      <SubmitButton pending={pending} pendingLabel="Sending" size="md">
        Send feedback
      </SubmitButton>
    </form>
  );
}
