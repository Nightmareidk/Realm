"use client";

import { X } from "@phosphor-icons/react";
import { BAN_DAYS, BAN_RULES, type BanRule, type StaffRole } from "@realm/contracts";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { pill } from "@/components/pill";
import { ApiError, api } from "@/lib/api";
import { cx } from "@/lib/cx";

export const RANK: Record<StaffRole, number> = { support: 1, moderator: 2, admin: 3, owner: 4 };
export const ROLES: Record<StaffRole, { name: string; a: string; can: string }> = {
  support: { name: "Support", a: "support staff", can: "Look up accounts and help with sign-in" },
  moderator: {
    name: "Moderator",
    a: "a moderator",
    can: "Handle reports, warn, and ban for up to 30 days",
  },
  admin: {
    name: "Admin",
    a: "an admin",
    can: "Ban for good, answer appeals and verify people",
  },
  owner: { name: "Owner", a: "the owner", can: "Everything" },
};

export const message = (err: unknown) =>
  err instanceof ApiError ? err.message : "That didn't work. Try again.";

export const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

export const inputClass =
  "w-full rounded-xl border border-line-strong bg-surface-sunken px-3.5 text-fg placeholder:text-fg-muted " +
  "focus-visible:border-accent focus-visible:outline-none";

export function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const load = useCallback(() => {
    const mine = ++latest.current;
    setError(null);
    api<T>(path)
      .then((d) => mine === latest.current && setData(d))
      .catch((err) => mine === latest.current && setError(message(err)));
  }, [path]);
  useEffect(() => {
    setData(null);
    load();
  }, [load]);
  return { data, error, load };
}

/** Loading, or what went wrong and a way to try again. */
export function Waiting({ error, retry }: { error: string | null; retry: () => void }) {
  if (!error) {
    return (
      <div className="space-y-2" role="status" aria-label="Loading">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-20 rounded-2xl bg-surface-raised motion-safe:animate-pulse" />
        ))}
      </div>
    );
  }
  return (
    <div className="rounded-2xl bg-surface-raised p-6" role="alert">
      <p className="text-fg">{error}</p>
      <button type="button" className={pill("ghost", "sm", "mt-3")} onClick={retry}>
        Try again
      </button>
    </div>
  );
}

export function Nothing({ children }: { children: ReactNode }) {
  return <p className="rounded-2xl bg-surface-raised p-8 text-center text-fg-soft">{children}</p>;
}

export function Badge({
  children,
  tone = "soft",
}: {
  children: ReactNode;
  tone?: "soft" | "blue" | "red" | "amber" | "mint";
}) {
  const tones = {
    soft: "bg-[color-mix(in_srgb,var(--r-text)_12%,transparent)] text-fg-soft",
    blue: "bg-[color-mix(in_srgb,#3b9cff_22%,var(--r-surface))] text-fg",
    red: "bg-[color-mix(in_srgb,var(--r-danger)_24%,var(--r-surface))] text-fg",
    amber: "bg-[color-mix(in_srgb,#ffb020_24%,var(--r-surface))] text-fg",
    mint: "bg-[color-mix(in_srgb,var(--r-success)_24%,var(--r-surface))] text-fg",
  };
  return (
    <span className={cx("rounded-full px-2.5 py-0.5 text-[0.8rem] font-bold", tones[tone])}>
      {children}
    </span>
  );
}

/** A few choices in a row, one picked. */
export function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="flex max-w-full gap-1 overflow-x-auto [scrollbar-width:none] rounded-full bg-surface-raised p-1">
      <legend className="sr-only">{label}</legend>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          onClick={() => onChange(v)}
          className={cx(
            "h-9 flex-auto shrink-0 rounded-full px-2.5 whitespace-nowrap sm:px-4 text-[0.92rem] font-bold transition-colors duration-150",
            v === value ? "bg-fg text-[var(--r-bg)]" : "text-fg-soft hover:text-fg",
          )}
        >
          {text}
        </button>
      ))}
    </fieldset>
  );
}

/** A window over the page, on the native dialog: it keeps focus inside, and Esc closes it. */
export function Sheet({
  title,
  side,
  onClose,
  children,
}: {
  title: string;
  /** Down the right edge, for reading; in the middle otherwise, for deciding. */
  side?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc already closes a dialog; this is the click outside
    <dialog
      ref={ref}
      aria-labelledby={id}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
      className={cx(
        "border border-line bg-surface p-0 text-fg backdrop:bg-black/65",
        side
          ? "mr-0 ml-auto h-dvh max-h-none w-full max-w-[34rem] md:rounded-l-3xl"
          : "m-auto w-[calc(100%-2rem)] max-w-[30rem] rounded-3xl",
      )}
    >
      <div className={cx("p-6", side && "min-h-full")}>
        <div className="flex items-start gap-3">
          <h2 id={id} className="min-w-0 flex-1 font-display text-[1.35rem] font-bold text-fg">
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={() => ref.current?.close()}
            className="-mt-1.5 -mr-2 grid size-11 shrink-0 place-items-center rounded-full text-fg-soft hover:bg-surface-raised hover:text-fg"
          >
            <X size={20} weight="bold" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Labelled({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="mt-4">
      <label htmlFor={id} className="block text-[0.95rem] font-bold text-fg">
        {label}
      </label>
      {hint && <p className="mt-0.5 text-[0.88rem] text-fg-soft">{hint}</p>}
      <div className="mt-1.5">{children(id)}</div>
    </div>
  );
}

/** The bottom of every decision: what went wrong, Cancel, and the one thing to press. */
function Actions({
  error,
  busy,
  confirm,
  danger,
  onCancel,
}: {
  error: string | null;
  busy: boolean;
  confirm: string;
  danger?: boolean;
  onCancel: () => void;
}) {
  return (
    <>
      {error && (
        <p className="mt-4 font-bold text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={pill("ghost", "md")}>
          Cancel
        </button>
        <button
          type="submit"
          aria-disabled={busy}
          className={
            danger
              ? pill("quiet", "md", "bg-[#d92c3a] text-white hover:bg-[#c02431] hover:text-white")
              : pill("action", "md")
          }
        >
          {busy ? "Saving" : confirm}
        </button>
      </div>
    </>
  );
}

function useSubmit(run: () => Promise<void>, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return {
    busy,
    error,
    setError,
    submit: async (e: FormEvent) => {
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        await run();
        onDone();
      } catch (err) {
        setError(message(err));
        setBusy(false);
      }
    },
  };
}

/** What a staff action needs before it goes: a short reason, kept in the record for good. */
export interface Ask {
  title: string;
  line?: string;
  confirm: string;
  danger?: boolean;
  /** Ask for something else too (a new username, an answer to send them). */
  value?: { label: string; hint?: string; initial: string; long?: boolean };
  run: (reason: string, value?: string) => Promise<void>;
}

export function AskDialog({
  ask,
  onClose,
  onDone,
}: {
  ask: Ask;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [value, setValue] = useState(ask.value?.initial ?? "");
  const { busy, error, submit } = useSubmit(
    () => ask.run(reason.trim(), ask.value ? value.trim() : undefined),
    () => {
      onDone("Done. It's in the staff record.");
      onClose();
    },
  );
  return (
    <Sheet title={ask.title} onClose={onClose}>
      <form onSubmit={submit}>
        {ask.line && <p className="mt-2 text-fg-soft">{ask.line}</p>}
        {ask.value && (
          <Labelled label={ask.value.label} hint={ask.value.hint}>
            {(id) =>
              ask.value?.long ? (
                <textarea
                  id={id}
                  rows={3}
                  maxLength={500}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  className={cx(inputClass, "py-2.5")}
                />
              ) : (
                <input
                  id={id}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  className={cx(inputClass, "h-11")}
                />
              )
            }
          </Labelled>
        )}
        <Why value={reason} onChange={setReason} />
        <Actions
          error={error}
          busy={busy}
          confirm={ask.confirm}
          danger={ask.danger}
          onCancel={onClose}
        />
      </form>
    </Sheet>
  );
}

function Why({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Labelled label="Note for staff" hint="Kept in the staff record. They never see this.">
      {(id) => (
        <textarea
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={2}
          required
          minLength={3}
          maxLength={300}
          className={cx(inputClass, "py-2.5")}
        />
      )}
    </Labelled>
  );
}

export interface Sanction {
  rule: BanRule;
  days?: 1 | 7 | 30 | null;
  message?: string;
  reason: string;
}

const SPANS = { 1: "1 day", 7: "7 days", 30: "30 days" } as const;

/** Warn or ban someone: what it was for, how long, what to tell them, and a note for staff. */
export function SanctionDialog({
  kind,
  username,
  canForever,
  alsoTakesDown,
  initialRule = "spam",
  run,
  onClose,
  onDone,
}: {
  kind: "warn" | "ban";
  username: string;
  canForever: boolean;
  alsoTakesDown?: boolean;
  initialRule?: BanRule;
  run: (s: Sanction) => Promise<void>;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const [rule, setRule] = useState<BanRule>(initialRule);
  const [span, setSpan] = useState<"1" | "7" | "30" | "forever">("7");
  const [told, setTold] = useState("");
  const [reason, setReason] = useState("");
  const ban = kind === "ban";
  const { busy, error, submit } = useSubmit(
    () =>
      run({
        rule,
        reason: reason.trim(),
        ...(told.trim() ? { message: told.trim() } : {}),
        ...(ban ? { days: span === "forever" ? null : (Number(span) as 1 | 7 | 30) } : {}),
      }),
    () => {
      onDone(ban ? `@${username} is banned.` : `@${username} got a warning.`);
      onClose();
    },
  );
  const spans: ["1" | "7" | "30" | "forever", string][] = [
    ...BAN_DAYS.map((d) => [String(d) as "1" | "7" | "30", SPANS[d]] as ["1" | "7" | "30", string]),
    ...(canForever ? [["forever", "For good"] as ["forever", string]] : []),
  ];
  return (
    <Sheet title={ban ? `Ban @${username}` : `Warn @${username}`} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="mt-2 text-fg-soft">
          {ban
            ? "They're signed out and nobody can see their account. Nothing is deleted, and you can undo it."
            : "Their account keeps working. They see the warning next time they open Realm, and get an email."}
          {alsoTakesDown ? " What was reported is taken down too." : ""}
        </p>
        {ban && (
          <div className="mt-4">
            <p className="mb-1.5 text-[0.95rem] font-bold text-fg">How long</p>
            <Choices label="How long" value={span} options={spans} onChange={setSpan} />
          </div>
        )}
        <Labelled label="What they did" hint="They're shown this.">
          {(id) => (
            <select
              id={id}
              value={rule}
              onChange={(e) => setRule(e.target.value as BanRule)}
              className={cx(inputClass, "h-11")}
            >
              {Object.entries(BAN_RULES).map(([k, text]) => (
                <option key={k} value={k}>
                  {text}
                </option>
              ))}
            </select>
          )}
        </Labelled>
        <Labelled label="Message to them (if you like)">
          {(id) => (
            <textarea
              id={id}
              rows={2}
              maxLength={500}
              value={told}
              onChange={(e) => setTold(e.target.value)}
              className={cx(inputClass, "py-2.5")}
            />
          )}
        </Labelled>
        <Why value={reason} onChange={setReason} />
        <Actions
          error={error}
          busy={busy}
          confirm={ban ? "Ban" : "Send the warning"}
          danger={ban}
          onCancel={onClose}
        />
      </form>
    </Sheet>
  );
}

/** Deleting someone's account: their username typed out, and the owner's newest two-step code. */
export function WipeDialog({
  id: userId,
  username,
  onClose,
  onDone,
}: {
  id: string;
  username: string;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const matches = typed.trim().replace(/^@/, "").toLowerCase() === username.toLowerCase();
  const { busy, error, setError, submit } = useSubmit(
    () =>
      api(`/admin/users/${userId}/wipe`, {
        body: { username: typed.trim(), code: code.trim(), reason: reason.trim() },
      }),
    () => {
      onDone(`@${username} will be deleted in 30 days.`);
      onClose();
    },
  );
  return (
    <Sheet title={`Delete @${username} for good`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          if (matches) return submit(e);
          e.preventDefault();
          setError(`Type ${username} exactly.`);
        }}
      >
        <p className="mt-2 text-fg-soft">
          They're banned the moment you press this. In 30 days their posts, photos, Stories and
          profile are deleted and can't come back. Until then you can stop it. A ban is nearly
          always enough.
        </p>
        <Labelled label={`Type ${username} to confirm`}>
          {(id) => (
            <input
              id={id}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              className={cx(inputClass, "h-11")}
            />
          )}
        </Labelled>
        <Labelled label="Your two-step code" hint="The newest one from your authenticator app.">
          {(id) => (
            <input
              id={id}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              minLength={6}
              className={cx(inputClass, "h-11 tabular-nums")}
            />
          )}
        </Labelled>
        <Why value={reason} onChange={setReason} />
        <Actions error={error} busy={busy} confirm="Delete in 30 days" danger onCancel={onClose} />
      </form>
    </Sheet>
  );
}
