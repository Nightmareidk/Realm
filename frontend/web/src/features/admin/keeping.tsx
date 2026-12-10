"use client";

import type { ReservedHandle, StaffAction, VerificationRequest } from "@realm/contracts";
import { type FormEvent, useState } from "react";
import { pill, textLink } from "@/components/pill";
import { Avatar } from "@/features/spaces/person";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  type Ask,
  AskDialog,
  Badge,
  Choices,
  inputClass,
  message,
  Nothing,
  useLoad,
  Waiting,
  when,
} from "./shared";

export function Verification({ onDone }: { onDone: (m: string) => void }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [status, setStatus] = useState<"pending" | "approved" | "rejected">("pending");
  const { data, error, load } = useLoad<{ items: VerificationRequest[] }>(
    `/admin/verification?status=${status}`,
  );
  const decide = (r: VerificationRequest, approve: boolean) =>
    setAsk({
      title: approve ? `Verify @${r.user.username}?` : `Turn down @${r.user.username}?`,
      line: approve
        ? `As ${r.kind === "business" ? "a business" : "a notable person"}: the badge shows at once.`
        : "Your reason is shown to them. They can ask again in a month.",
      confirm: approve ? "Verify" : "Turn down",
      run: async (reason) => {
        await api(`/admin/verification/${r.id}`, { body: { approve, reason } });
      },
    });
  return (
    <div>
      <div className="flex">
        <Choices
          label="Which requests"
          value={status}
          onChange={setStatus}
          options={[
            ["pending", "Waiting"],
            ["approved", "Verified"],
            ["rejected", "Turned down"],
          ]}
        />
      </div>
      <div className="mt-4">{!data && <Waiting error={error} retry={load} />}</div>
      <ul className="mt-4 space-y-3">
        {data?.items.map((r) => (
          <li key={r.id} className="rounded-2xl bg-surface-raised p-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-fg">{r.realName}</span>
              <Badge tone="blue">{r.kind === "business" ? "Business" : "Notable person"}</Badge>
              <Badge>{r.category}</Badge>
              <span className="text-sm text-fg-soft">
                @{r.user.username} · {new Date(r.createdAt).toLocaleDateString()}
              </span>
            </div>
            <ul className="mt-3 space-y-1">
              {r.links.map((l) => (
                <li key={l}>
                  <a
                    className={cx(textLink, "break-all")}
                    href={l}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                  >
                    {l}
                  </a>
                </li>
              ))}
            </ul>
            {r.note && <p className="mt-2 text-fg-soft">"{r.note}"</p>}
            {r.reason && <p className="mt-2 text-fg-soft">Answer: {r.reason}</p>}
            {r.status === "pending" && (
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  className={pill("ghost", "sm")}
                  onClick={() => decide(r, false)}
                >
                  Turn down
                </button>
                <button
                  type="button"
                  className={pill("action", "sm")}
                  onClick={() => decide(r, true)}
                >
                  Verify
                </button>
              </div>
            )}
          </li>
        ))}
        {data && data.items.length === 0 && (
          <li className="rounded-2xl bg-surface-raised p-8 text-center text-fg-soft">
            Nothing here.
          </li>
        )}
      </ul>
      {ask && (
        <AskDialog
          ask={ask}
          onClose={() => setAsk(null)}
          onDone={(m) => {
            onDone(m);
            load();
          }}
        />
      )}
    </div>
  );
}

export function Names({ onDone }: { onDone: (m: string) => void }) {
  const [q, setQ] = useState("");
  const { data, error, load } = useLoad<{ items: ReservedHandle[]; builtInCount: number }>(
    `/admin/reserved${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`,
  );
  const [handle, setHandle] = useState("");
  const [label, setLabel] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  async function add(e: FormEvent) {
    e.preventDefault();
    try {
      await api("/admin/reserved", { body: { handle, label } });
      setHandle("");
      setLabel("");
      setProblem(null);
      onDone(`Kept back: ${handle}`);
      load();
    } catch (err) {
      setProblem(message(err));
    }
  }
  async function remove(h: string) {
    try {
      await api(`/admin/reserved/${encodeURIComponent(h)}`, { method: "DELETE" });
      onDone(`Released: ${h}`);
      load();
    } catch (err) {
      setProblem(message(err));
    }
  }
  return (
    <div>
      <p className="max-w-[60ch] text-fg-soft">
        Nobody can sign up as these names or near copies of them ("the_real_ninja",
        "ninja.official"). Staff give one to the right verified account by renaming it.{" "}
        {data ? `${data.builtInCount} famous names are built in.` : ""}
      </p>
      <form onSubmit={add} className="mt-4 flex flex-wrap gap-2">
        <input
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder="Name to keep, like ninja"
          aria-label="Name to keep back"
          className={cx(inputClass, "h-11 max-w-[16rem] flex-1")}
        />
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Who it's for, like Ninja"
          aria-label="Who it's for"
          className={cx(inputClass, "h-11 max-w-[16rem] flex-1")}
        />
        <button type="submit" className={pill("action", "md")}>
          Keep it back
        </button>
      </form>
      {problem && (
        <p className="mt-2 font-bold text-danger" role="alert">
          {problem}
        </p>
      )}
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search kept-back names"
        aria-label="Search kept-back names"
        className={cx(inputClass, "mt-6 h-11 max-w-sm")}
      />
      {error && <p className="mt-4 text-fg-soft">{error}</p>}
      <ul className="mt-4 divide-y divide-[var(--r-border)] rounded-2xl bg-surface-raised">
        {data?.items.map((h) => (
          <li key={`${h.builtIn}-${h.handle}`} className="flex items-center gap-3 p-4">
            <span className="font-bold text-fg">{h.handle}</span>
            <span className="text-fg-soft">{h.label}</span>
            {h.builtIn && <Badge>Built in</Badge>}
            {h.claimedBy && <Badge tone="blue">Given to @{h.claimedBy.username}</Badge>}
            {!h.builtIn && (
              <button
                type="button"
                className={cx(pill("quiet", "sm"), "ml-auto")}
                onClick={() => remove(h.handle)}
              >
                Release
              </button>
            )}
          </li>
        ))}
        {data && data.items.length === 0 && (
          <li className="p-6 text-fg-soft">
            {q ? "None match." : "Search to see the built-in names, or add one."}
          </li>
        )}
      </ul>
    </div>
  );
}

/** What each kind of staff action is called, in words. */
const ACTIONS: Record<string, string> = {
  "user.update": "changed an account",
  "user.warn": "warned someone",
  "user.ban": "banned someone",
  "user.unban": "let someone back in",
  "user.wipe": "set an account to be deleted",
  "user.wipe_stop": "stopped a deletion",
  "user.send_reset": "sent a password reset",
  "user.sign_out": "signed someone out everywhere",
  "appeal.accept": "accepted an appeal",
  "appeal.reject": "turned down an appeal",
  "report.dismiss": "dismissed a report",
  "report.remove": "took something down",
  "report.warn": "warned someone over a report",
  "report.ban": "banned someone over a report",
  "verification.approve": "verified someone",
  "verification.reject": "turned down a verification",
  "reserved.add": "kept a name back",
  "reserved.remove": "released a name",
  "track.add": "added a song",
  "track.hide": "hid a song",
  "track.show": "brought a song back",
};

/** "banned @kofi", with their name where the words have a place for one. */
function sentence(a: StaffAction) {
  const words = ACTIONS[a.action] ?? a.action.replace(/[._]/g, " ");
  if (!a.about) return words;
  const at = `@${a.about.username}`;
  return words.includes("someone") ? words.replace("someone", at) : `${words}: ${at}`;
}

export function Record() {
  const { data, error, load } = useLoad<{ items: StaffAction[] }>("/admin/log");
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <Waiting error={error} retry={load} />;
  if (data.items.length === 0) return <Nothing>No staff actions yet.</Nothing>;
  return (
    <ul className="overflow-hidden rounded-2xl bg-surface-raised">
      {data.items.map((a) => (
        <li key={a.id} className="flex items-start gap-3 border-line p-4 not-first:border-t">
          <Avatar user={a.actor} size={36} />
          <div className="min-w-0 flex-1">
            <p className="text-fg">
              <span className="font-bold">@{a.actor.username}</span> {sentence(a)}
            </p>
            {a.reason && <p className="mt-0.5 text-fg-soft [overflow-wrap:anywhere]">{a.reason}</p>}
            <p className="mt-0.5 text-[0.9rem] text-fg-soft">
              {when(a.createdAt)}
              <button
                type="button"
                aria-expanded={open === a.id}
                onClick={() => setOpen(open === a.id ? null : a.id)}
                className={cx(textLink, "ml-3 py-1")}
              >
                {open === a.id ? "Less" : "Details"}
              </button>
            </p>
            {open === a.id && (
              <pre className="mt-2 overflow-x-auto rounded-xl bg-surface-sunken p-3 text-[0.8rem] text-fg-soft">
                {JSON.stringify({ [a.targetType]: a.targetId, ...a.detail }, null, 2)}
              </pre>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
