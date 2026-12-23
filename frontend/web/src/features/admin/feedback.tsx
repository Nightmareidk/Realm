"use client";

import type { AdminFeedback, FeedbackKind, StaffRole } from "@realm/contracts";
import { useState } from "react";
import { pill } from "@/components/pill";
import { Avatar } from "@/features/spaces/person";
import { api } from "@/lib/api";
import { Account, AccountLink } from "./accounts";
import { Badge, Choices, message, Nothing, useLoad, Waiting, when } from "./shared";

const ABOUT: Record<FeedbackKind, string> = {
  child_safety: "Child safety",
  problem: "Problem",
  idea: "Idea",
  other: "Something else",
};

/** What people sent from Settings, Send feedback. Child safety concerns come first. */
export function Feedback({ role, onDone }: { role: StaffRole; onDone: (m: string) => void }) {
  const [status, setStatus] = useState<"open" | "done">("open");
  const { data, error, load } = useLoad<{ items: AdminFeedback[] }>(
    `/admin/feedback?status=${status}`,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const finish = async (id: string) => {
    setBusy(id);
    try {
      await api(`/admin/feedback/${id}/done`, { method: "POST" });
      onDone("Marked as done.");
    } catch (err) {
      onDone(message(err));
    } finally {
      setBusy(null);
      load();
    }
  };

  return (
    <div>
      <div className="flex">
        <Choices
          label="Which feedback"
          value={status}
          onChange={setStatus}
          options={[
            ["open", "To read"],
            ["done", "Done"],
          ]}
        />
      </div>
      <div className="mt-4">
        {!data ? (
          <Waiting error={error} retry={load} />
        ) : data.items.length === 0 ? (
          <Nothing>
            {status === "open" ? "No feedback to read. You're all caught up." : "Nothing here yet."}
          </Nothing>
        ) : (
          <ul className="space-y-3">
            {data.items.map((f) => (
              <li key={f.id} className="rounded-2xl bg-surface-raised p-5">
                <div className="flex items-center gap-3">
                  <Avatar user={f.user} size={40} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-bold text-fg">@{f.user.username}</p>
                    <p className="text-[0.9rem] text-fg-soft">
                      {when(f.createdAt)}
                      {f.client ? `, ${f.client}` : ""}
                    </p>
                  </div>
                  <Badge tone={f.kind === "child_safety" ? "red" : "blue"}>{ABOUT[f.kind]}</Badge>
                </div>
                <blockquote className="mt-4 rounded-xl bg-surface-sunken p-4 whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
                  {f.message}
                </blockquote>
                <div className="mt-4 flex flex-wrap gap-2">
                  {!f.done && (
                    <button
                      type="button"
                      disabled={busy === f.id}
                      className={pill("action", "sm")}
                      onClick={() => void finish(f.id)}
                    >
                      Mark as done
                    </button>
                  )}
                  <AccountLink username={f.user.username} onClick={() => setOpen(f.user.id)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {open && <Account id={open} role={role} onClose={() => setOpen(null)} onDone={onDone} />}
    </div>
  );
}
