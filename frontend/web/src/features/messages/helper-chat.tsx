"use client";

/**
 * For the course, remove after it (shown only while NEXT_PUBLIC_COURSE_DEMO is "on").
 * Realm Helper on the website, the same chatbot as the app's (`frontend/app/app/message-helper.tsx`)
 * and the same server routes: `POST /helper/write` and `POST /helper/report`. You say what you
 * want to say, it writes a message you can copy into a chat. It sees only what you type here,
 * never your chats, and only after you agree to that text going to Groq, the AI service.
 */
import {
  ArrowLeft,
  ArrowUp,
  EyeSlash,
  Lock,
  PaperPlaneTilt,
  ShieldCheck,
  Sparkle,
} from "@phosphor-icons/react";
import Link from "next/link";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { pill } from "@/components/pill";
import { useRealm } from "@/features/realtime/store";
import { ApiError, api } from "@/lib/api";
import { cx } from "@/lib/cx";

export const HELPER_NAME = "Realm Helper";
/** Most characters the helper takes, and the most for a report's reason (the server checks too). */
const MAX_MESSAGE = 1000;
const MAX_REASON = 300;
const DAILY = 20;

/** Kept in this browser, per account, like the app keeps it per phone. Same version as the app. */
const consentKey = (userId: string) => `ai-helper-consent.v1.${userId}`;

type Consent = "checking" | "ask" | "yes";
type Turn = { id: number; asked: string; answer: string };
type Note = { tone: "done" | "danger"; text: string };

function readConsent(userId: string): Consent {
  try {
    return window.localStorage.getItem(consentKey(userId)) === "yes" ? "yes" : "ask";
  } catch {
    return "ask";
  }
}

function saveConsent(userId: string, yes: boolean) {
  try {
    if (yes) window.localStorage.setItem(consentKey(userId), "yes");
    else window.localStorage.removeItem(consentKey(userId));
  } catch {
    // Private windows may refuse storage: it's asked again next time.
  }
}

/** What the person reads for each failure, in plain words (the same as the app). */
function sayError(err: unknown, what: "write" | "report"): string {
  if (err instanceof ApiError) {
    if (err.status === 429) {
      return what === "write"
        ? `You've used today's ${DAILY} messages from the helper. Try again tomorrow.`
        : "You've sent a lot of reports today. Try again tomorrow.";
    }
    if (err.status === 401) return "Your sign-in has ended. Sign in again, then try once more.";
    if (err.status === 503 || err.status === 404) {
      return "The helper isn't available right now. Try again soon.";
    }
    if (err.status === 400) {
      return what === "write"
        ? `Type what you want to say (up to ${MAX_MESSAGE} characters).`
        : `Write a short reason (up to ${MAX_REASON} characters).`;
    }
  }
  return what === "write"
    ? "Couldn't reach Realm. Check your connection and try again."
    : "The report couldn't be sent. Try again.";
}

/** Ideas to tap before the first message, so people see what the helper is for. */
const IDEAS = [
  "Say happy birthday to my best friend",
  "Ask the group to move plans to Friday, politely",
  "Say sorry I missed the call",
];

const FACTS = [
  {
    icon: PaperPlaneTilt,
    title: "What you type here is sent to Groq",
    line: "Groq runs the AI that writes your message. Realm doesn't keep what you type.",
  },
  {
    icon: Lock,
    title: "Your chats are never sent",
    line: "Not your messages, name, email or contacts either.",
  },
  {
    icon: EyeSlash,
    title: "Leave out secrets",
    line: "No passwords, bank details or private facts about other people.",
  },
];

/** The helper's picture: a sparkle on Realm's sunset, so it never passes for a person. */
export function HelperAvatar({ size = 48 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-full bg-[linear-gradient(135deg,#ff6a5c,#ff9a5c_55%,#ffc46b)] text-white"
      style={{ width: size, height: size }}
    >
      <Sparkle size={Math.round(size * 0.5)} weight="fill" />
    </span>
  );
}

/** The small "AI" tag next to the helper's name. */
export function AiTag() {
  return (
    <span className="rounded-[0.4rem] bg-[#ff6a5c]/18 px-1.5 py-px text-[0.7rem] font-bold tracking-[0.04em] text-[#ff8a7a]">
      AI
    </span>
  );
}

/** The helper pinned at the top of the inbox, opened like any other chat. */
export function HelperRow({ active }: { active: boolean }) {
  return (
    <Link
      href="/messages/helper"
      aria-current={active ? "page" : undefined}
      aria-label={`${HELPER_NAME}, AI chatbot, pinned. Ask it to write a message for you.`}
      className={cx(
        "flex items-center gap-3 rounded-[1rem] px-2.5 py-2.5 transition-colors duration-150 ease-out hover:bg-fg/[0.05]",
        active && "bg-fg/8 hover:bg-fg/8",
      )}
    >
      <HelperAvatar size={48} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[0.98rem] font-semibold text-fg">{HELPER_NAME}</span>
          <AiTag />
        </span>
        <span className="block truncate text-[0.88rem] text-fg-soft">
          Tell it what to say, it writes the message
        </span>
      </span>
    </Link>
  );
}

function BotBubble({ children }: { children: ReactNode }) {
  return (
    <div className="flex max-w-[88%] items-end gap-2 self-start">
      <HelperAvatar size={30} />
      <div className="min-w-0 space-y-1 rounded-[1.2rem] rounded-bl-[0.4rem] bg-surface-raised px-3.5 py-2.5 text-fg">
        {children}
      </div>
    </div>
  );
}

function Consent({
  agreed,
  onAgree,
  onDecline,
}: {
  agreed: boolean;
  onAgree: () => void;
  onDecline: () => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[34rem] flex-1 flex-col px-6 py-8">
      <span className="text-[#ff6a5c]">
        <Sparkle aria-hidden="true" size={36} weight="fill" />
      </span>
      <h2 className="mt-4 font-display text-[2rem] leading-[1.1] font-bold tracking-[-0.025em] text-fg">
        AI writes it. You decide.
      </h2>
      <ul className="mt-7 space-y-5">
        {FACTS.map((f) => (
          <li key={f.title} className="flex gap-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-[0.9rem] bg-surface-raised text-fg">
              <f.icon aria-hidden="true" size={22} />
            </span>
            <span>
              <span className="block font-bold text-fg">{f.title}</span>
              <span className="mt-0.5 block text-[0.95rem] text-fg-soft">{f.line}</span>
            </span>
          </li>
        ))}
      </ul>
      <Link
        href="/privacy#message-helper"
        className="mt-6 self-start rounded font-bold text-fg underline underline-offset-[0.22em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        Read the privacy policy
      </Link>
      <div className="mt-8 flex flex-wrap gap-2">
        <button type="button" onClick={onAgree} className={pill("action", "md")}>
          {agreed ? "Keep it on" : "Agree and continue"}
        </button>
        <button type="button" onClick={onDecline} className={pill("ghost", "md")}>
          {agreed ? "Turn it off" : "Not now"}
        </button>
      </div>
    </div>
  );
}

export function HelperChat() {
  const liveMeId = useRealm((s) => s.me?.id ?? null);
  // The live connection may still be starting (or blocked): ask the server who this is instead.
  const [askedMeId, setAskedMeId] = useState<string | null>(null);
  const meId = liveMeId ?? askedMeId;
  const [consent, setConsent] = useState<Consent>("checking");
  const [details, setDetails] = useState(false);
  const [message, setMessage] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [left, setLeft] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
  const [reporting, setReporting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [reportPending, setReportPending] = useState(false);
  const [notes, setNotes] = useState<Record<number, Note>>({});
  const next = useRef(1);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (liveMeId) return;
    let live = true;
    api<{ id: string }>("/users/@me")
      .then((u) => live && setAskedMeId(u.id))
      .catch(() => live && setConsent("ask"));
    return () => {
      live = false;
    };
  }, [liveMeId]);

  useEffect(() => {
    if (meId) setConsent(readConsent(meId));
  }, [meId]);

  // Keep the newest line in view (without a smooth scroll for people who asked for less motion).
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when something is added.
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    end.current?.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
  }, [turns.length, pending, reporting]);

  const ask = async (text?: string) => {
    if (pending || consent !== "yes") return;
    const asked = (text ?? message).trim();
    if (!asked) return setNotice("Type what you want to say first.");
    setNotice("");
    setPending(true);
    try {
      const res = await api<{ answer: string; left: number }>("/helper/write", {
        method: "POST",
        body: { message: asked.slice(0, MAX_MESSAGE) },
      });
      setTurns((all) => [...all, { id: next.current++, asked, answer: res.answer }]);
      setLeft(res.left);
      if (text === undefined) setMessage("");
    } catch (err) {
      setNotice(sayError(err, "write"));
    } finally {
      setPending(false);
    }
  };

  const copy = async (turn: Turn) => {
    try {
      await navigator.clipboard.writeText(turn.answer);
      setCopied(turn.id);
    } catch {
      setNotice("Couldn't copy. Select the answer and copy it instead.");
    }
  };

  const openReport = (turn: Turn) => {
    setReporting(turn.id);
    setReason("");
    setNotes(({ [turn.id]: _, ...rest }) => rest);
  };

  const report = async (e: FormEvent, turn: Turn) => {
    e.preventDefault();
    if (reportPending) return;
    const why = reason.trim();
    if (!why) {
      setNotes((all) => ({ ...all, [turn.id]: { tone: "danger", text: "Write a short reason." } }));
      return;
    }
    setReportPending(true);
    try {
      await api("/helper/report", { method: "POST", body: { answer: turn.answer, reason: why } });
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
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask();
  };

  const header = (
    <header className="flex items-center gap-3 border-b border-line px-3 py-2.5 md:px-5">
      <Link
        href="/messages"
        className="grid size-10 place-items-center rounded-full text-fg hover:bg-fg/8 lg:hidden"
      >
        <ArrowLeft aria-hidden="true" size={22} />
        <span className="sr-only">Back to Messages</span>
      </Link>
      <HelperAvatar size={36} />
      <h1 className="flex min-w-0 flex-1 items-center gap-1.5 font-bold text-fg">
        <span className="truncate">{HELPER_NAME}</span>
        <AiTag />
      </h1>
      {consent === "yes" && !details && (
        <button
          type="button"
          onClick={() => setDetails(true)}
          title="What the helper sends, and turning it off"
          className="grid size-10 place-items-center rounded-full text-fg hover:bg-fg/8"
        >
          <ShieldCheck aria-hidden="true" size={22} />
          <span className="sr-only">What the helper sends, and turning it off</span>
        </button>
      )}
    </header>
  );

  if (consent !== "yes" || details) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        {consent === "checking" ? (
          <p role="status" className="px-5 py-6 text-fg-soft">
            Loading…
          </p>
        ) : (
          <Consent
            agreed={consent === "yes"}
            onAgree={() => {
              if (meId) saveConsent(meId, true);
              setConsent("yes");
              setDetails(false);
            }}
            onDecline={() => {
              if (meId) saveConsent(meId, false);
              setConsent("ask");
              setDetails(false);
              setTurns([]);
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      <div
        role="log"
        aria-live="polite"
        aria-label={`Conversation with ${HELPER_NAME}`}
        className="flex min-h-[18rem] flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-5 md:px-6"
      >
        <div className="flex flex-col items-center gap-2 pb-3 text-center">
          <HelperAvatar size={72} />
          <p className="flex items-center gap-1.5 font-display text-[1.25rem] font-bold text-fg">
            {HELPER_NAME} <AiTag />
          </p>
          <p className="max-w-[34ch] text-[0.92rem] text-fg-soft">
            A chatbot that writes messages for you. It only sees what you type here, never your
            chats.
          </p>
        </div>
        <BotBubble>
          <p>
            Hi! Tell me what you want to say and who it's for, and I'll write it. You can copy it
            into any chat.
          </p>
        </BotBubble>
        {turns.length === 0 && (
          <ul aria-label="Ideas to try" className="flex flex-col items-start gap-2 pl-[38px]">
            {IDEAS.map((idea) => (
              <li key={idea}>
                <button
                  type="button"
                  onClick={() => void ask(idea)}
                  disabled={pending}
                  className="min-h-10 rounded-full px-3.5 text-[0.9rem] font-bold text-fg shadow-[inset_0_0_0_1.5px_var(--r-border-strong)] transition-colors duration-150 hover:bg-fg/8 disabled:opacity-50"
                >
                  {idea}
                </button>
              </li>
            ))}
          </ul>
        )}
        {turns.map((turn) => {
          const note = notes[turn.id];
          const done = note?.tone === "done";
          return (
            <div key={turn.id} className="flex flex-col gap-2">
              <p className="max-w-[80%] self-end rounded-[1.2rem] rounded-br-[0.4rem] bg-accent px-3.5 py-2.5 text-on-accent">
                <span className="sr-only">You: </span>
                {turn.asked}
              </p>
              <BotBubble>
                <p className="text-[0.72rem] font-bold tracking-[0.04em] text-accent">AI answer</p>
                <p className="whitespace-pre-wrap select-text">{turn.answer}</p>
              </BotBubble>
              <div className="flex flex-wrap gap-2 pl-[38px]">
                <button
                  type="button"
                  onClick={() => void copy(turn)}
                  className={pill("ghost", "sm")}
                >
                  {copied === turn.id ? "Copied" : "Copy"}
                </button>
                {!done && reporting !== turn.id && (
                  <button
                    type="button"
                    onClick={() => openReport(turn)}
                    className={pill("ghost", "sm")}
                  >
                    Report
                  </button>
                )}
              </div>
              {reporting === turn.id && (
                <form onSubmit={(e) => void report(e, turn)} className="space-y-2 pl-[38px]">
                  <label htmlFor={`reason-${turn.id}`} className="block font-bold text-fg">
                    Why are you reporting this answer?
                  </label>
                  <p id={`reason-hint-${turn.id}`} className="text-[0.88rem] text-fg-soft">
                    A few words, for example: it's rude, or it's wrong.
                  </p>
                  <input
                    id={`reason-${turn.id}`}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={MAX_REASON}
                    autoComplete="off"
                    aria-describedby={`reason-hint-${turn.id}`}
                    // biome-ignore lint/a11y/noAutofocus: the field the person just asked to open.
                    autoFocus
                    className="h-11 w-full max-w-[28rem] rounded-input bg-base/70 px-4 text-fg shadow-[inset_0_0_0_1.5px_var(--r-border-strong)] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--r-focus)]"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="submit"
                      aria-disabled={reportPending || undefined}
                      className={pill("action", "sm")}
                    >
                      {reportPending ? "Sending…" : "Send report"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setReporting(null)}
                      className={pill("ghost", "sm")}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
              {note &&
                (done ? (
                  <p role="status" className="pl-[38px] text-[0.9rem] text-fg-soft">
                    {note.text}
                  </p>
                ) : (
                  <p role="alert" className="pl-[38px] text-[0.9rem] text-danger">
                    {note.text}
                  </p>
                ))}
            </div>
          );
        })}
        {pending && (
          <BotBubble>
            <span role="status" className="text-fg-soft">
              {HELPER_NAME} is writing…
            </span>
          </BotBubble>
        )}
        {notice && (
          <p role="alert" className="text-[0.92rem] text-danger">
            {notice}
          </p>
        )}
        <div ref={end} />
      </div>
      <form onSubmit={submit} className="border-t border-line px-3 pt-2.5 pb-3 md:px-5">
        <div className="flex items-end gap-2 rounded-[1.5rem] bg-surface py-1.5 pr-1.5 pl-4 shadow-[inset_0_0_0_1px_var(--r-border-strong)]">
          <label htmlFor="helper-message" className="sr-only">
            What do you want to say?
          </label>
          <textarea
            id="helper-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void ask();
              }
            }}
            maxLength={MAX_MESSAGE}
            rows={1}
            placeholder={`Message ${HELPER_NAME}`}
            className="max-h-32 min-h-10 flex-1 resize-none bg-transparent py-2 text-fg outline-none placeholder:text-fg-muted"
          />
          <button
            type="submit"
            aria-disabled={pending || !message.trim() || undefined}
            className={cx(
              "grid size-10 shrink-0 place-items-center rounded-full bg-[#ff6a5c] text-white transition-opacity duration-150",
              (pending || !message.trim()) && "opacity-40",
            )}
          >
            <ArrowUp aria-hidden="true" size={19} weight="bold" />
            <span className="sr-only">Send to {HELPER_NAME}</span>
          </button>
        </div>
        <p className="mt-1.5 text-center text-[0.8rem] text-fg-soft" aria-live="polite">
          Goes to Groq, an AI service. It can be wrong.{" "}
          {left !== null ? `${left} left today.` : `${DAILY} a day.`}
        </p>
      </form>
    </div>
  );
}
