"use client";

import {
  type AdminAppeal,
  type AdminReport,
  BAN_RULES,
  type BanRule,
  type ReportReason,
  type StaffRole,
} from "@realm/contracts";
import { useState } from "react";
import { pill, textLink } from "@/components/pill";
import { Avatar } from "@/features/spaces/person";
import { api } from "@/lib/api";
import { Account, AccountLink } from "./accounts";
import {
  type Ask,
  AskDialog,
  Badge,
  Choices,
  day,
  Nothing,
  RANK,
  SanctionDialog,
  useLoad,
  Waiting,
  when,
} from "./shared";

const REASONS: Record<ReportReason, { label: string; rule: BanRule }> = {
  spam: { label: "Spam", rule: "spam" },
  harassment: { label: "Harassment", rule: "harassment" },
  hate: { label: "Hate speech", rule: "hate" },
  sexual_content: { label: "Sexual content", rule: "nudity" },
  sexual_minors: { label: "Child safety", rule: "child_safety" },
  violence: { label: "Violence", rule: "violence" },
  self_harm: { label: "Self-harm", rule: "self_harm" },
  impersonation: { label: "Impersonation", rule: "impersonation" },
  intellectual_property: { label: "Copied work", rule: "other" },
  other: { label: "Something else", rule: "other" },
};

const THING: Record<AdminReport["targetType"], string> = {
  user: "account",
  post: "post",
  comment: "comment",
  message: "message",
  community: "Space",
};

export function Reports({ role, onDone }: { role: StaffRole; onDone: (m: string) => void }) {
  const [status, setStatus] = useState<"open" | "actioned" | "dismissed">("open");
  const { data, error, load } = useLoad<{ items: AdminReport[] }>(
    `/admin/reports?status=${status}`,
  );
  const [ask, setAsk] = useState<Ask | null>(null);
  const [punish, setPunish] = useState<{ r: AdminReport; kind: "warn" | "ban" } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const done = (m: string) => {
    onDone(m);
    load();
  };
  const decide = (r: AdminReport, action: "dismiss" | "remove") =>
    setAsk({
      title:
        action === "dismiss" ? "Dismiss this report?" : `Take the ${THING[r.targetType]} down?`,
      line:
        action === "dismiss"
          ? "Nothing changes for the person reported. Other reports on the same thing close too."
          : "Nobody can see it any more. Other reports on the same thing close too.",
      confirm: action === "dismiss" ? "Dismiss" : "Take it down",
      danger: action === "remove",
      run: (reason) => api(`/admin/reports/${r.id}`, { body: { action, reason } }),
    });

  return (
    <div>
      <div className="flex">
        <Choices
          label="Which reports"
          value={status}
          onChange={setStatus}
          options={[
            ["open", "To do"],
            ["actioned", "Acted on"],
            ["dismissed", "Dismissed"],
          ]}
        />
      </div>
      <div className="mt-4">
        {!data ? (
          <Waiting error={error} retry={load} />
        ) : data.items.length === 0 ? (
          <Nothing>
            {status === "open"
              ? "No reports to look at. You're all caught up."
              : "Nothing here yet."}
          </Nothing>
        ) : (
          <ul className="space-y-3">
            {data.items.map((r) => {
              const said = typeof r.evidence.content === "string" ? r.evidence.content : "";
              const postId = typeof r.evidence.postId === "string" ? r.evidence.postId : undefined;
              return (
                <li key={r.id} className="rounded-2xl bg-surface-raised p-5">
                  <div className="flex items-center gap-3">
                    {r.owner && <Avatar user={r.owner} size={40} />}
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-fg [overflow-wrap:anywhere]">
                        {r.owner
                          ? r.targetType === "user"
                            ? `@${r.owner.username}`
                            : `A ${THING[r.targetType]} by @${r.owner.username}`
                          : `A ${THING[r.targetType]}${typeof r.evidence.name === "string" ? `: ${r.evidence.name}` : ""}`}
                      </p>
                      <p className="text-[0.9rem] text-fg-soft">
                        Reported by @{r.reporter.username}, {when(r.createdAt)}
                      </p>
                    </div>
                    <Badge tone={r.reason === "sexual_minors" ? "red" : "amber"}>
                      {REASONS[r.reason].label}
                    </Badge>
                  </div>
                  {said && (
                    <blockquote className="mt-4 rounded-xl bg-surface-sunken p-4 whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
                      {said}
                    </blockquote>
                  )}
                  {r.details && (
                    <p className="mt-3 text-fg-soft [overflow-wrap:anywhere]">
                      What they told us: {r.details}
                    </p>
                  )}
                  {postId && (
                    <a
                      href={`/p/${postId}`}
                      target="_blank"
                      rel="noopener"
                      className={`${textLink} mt-3 inline-block`}
                    >
                      See the post
                    </a>
                  )}
                  <div className="mt-4 flex flex-wrap gap-2">
                    {r.status === "open" && (
                      <>
                        {r.owner && (
                          <>
                            <button
                              type="button"
                              className={pill(
                                "quiet",
                                "sm",
                                "bg-[#d92c3a] text-white hover:bg-[#c02431] hover:text-white",
                              )}
                              onClick={() => setPunish({ r, kind: "ban" })}
                            >
                              Ban them
                            </button>
                            <button
                              type="button"
                              className={pill("ghost", "sm")}
                              onClick={() => setPunish({ r, kind: "warn" })}
                            >
                              Warn them
                            </button>
                          </>
                        )}
                        {r.targetType !== "user" && r.targetType !== "community" && (
                          <button
                            type="button"
                            className={pill("ghost", "sm")}
                            onClick={() => decide(r, "remove")}
                          >
                            Only take it down
                          </button>
                        )}
                        <button
                          type="button"
                          className={pill("ghost", "sm")}
                          onClick={() => decide(r, "dismiss")}
                        >
                          Dismiss
                        </button>
                      </>
                    )}
                    {r.owner && (
                      <AccountLink
                        username={r.owner.username}
                        onClick={() => r.owner && setOpen(r.owner.id)}
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {ask && <AskDialog ask={ask} onClose={() => setAsk(null)} onDone={done} />}
      {punish?.r.owner && (
        <SanctionDialog
          kind={punish.kind}
          username={punish.r.owner.username}
          canForever={RANK[role] >= RANK.admin}
          alsoTakesDown={["post", "comment", "message"].includes(punish.r.targetType)}
          initialRule={REASONS[punish.r.reason].rule}
          run={(s) => api(`/admin/reports/${punish.r.id}`, { body: { action: punish.kind, ...s } })}
          onClose={() => setPunish(null)}
          onDone={done}
        />
      )}
      {open && <Account id={open} role={role} onClose={() => setOpen(null)} onDone={done} />}
    </div>
  );
}

export function Appeals({ onDone }: { onDone: (m: string) => void }) {
  const [status, setStatus] = useState<"pending" | "accepted" | "rejected">("pending");
  const { data, error, load } = useLoad<{ items: AdminAppeal[] }>(
    `/admin/appeals?status=${status}`,
  );
  const [ask, setAsk] = useState<Ask | null>(null);
  const answer = ({ user, action }: AdminAppeal, accept: boolean) =>
    setAsk({
      title: accept ? `Let @${user.username} back in?` : `Turn down @${user.username}'s appeal?`,
      line: accept
        ? "The ban ends now. They get an email."
        : "The ban stays, and they can't appeal it again. They get an email.",
      confirm: accept ? "Let them in" : "Turn it down",
      danger: !accept,
      value: { label: "Message to them (if you like)", initial: "", long: true },
      run: (reason, said) =>
        api(`/admin/appeals/${action.id}`, {
          body: { accept, reason, ...(said ? { answer: said } : {}) },
        }),
    });
  return (
    <div>
      <div className="flex">
        <Choices
          label="Which appeals"
          value={status}
          onChange={setStatus}
          options={[
            ["pending", "Waiting"],
            ["accepted", "Let back in"],
            ["rejected", "Turned down"],
          ]}
        />
      </div>
      <div className="mt-4">
        {!data ? (
          <Waiting error={error} retry={load} />
        ) : data.items.length === 0 ? (
          <Nothing>{status === "pending" ? "No appeals to answer." : "Nothing here yet."}</Nothing>
        ) : (
          <ul className="space-y-3">
            {data.items.map((a) => {
              const { user, action } = a;
              return (
                <li key={action.id} className="rounded-2xl bg-surface-raised p-5">
                  <div className="flex items-center gap-3">
                    <Avatar user={user} size={40} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-bold text-fg">@{user.username}</p>
                      <p className="text-[0.9rem] text-fg-soft">
                        {action.appeal && `Appealed ${when(action.appeal.at)}`}
                      </p>
                    </div>
                    <Badge tone="red">
                      {action.kind === "wipe"
                        ? "Being deleted"
                        : action.until
                          ? `Until ${day(action.until)}`
                          : "For good"}
                    </Badge>
                  </div>
                  <blockquote className="mt-4 rounded-xl bg-surface-sunken p-4 whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
                    {action.appeal?.text}
                  </blockquote>
                  <p className="mt-3 text-fg-soft">
                    Banned{action.by ? ` by @${action.by.username}` : ""}
                    {action.rule ? ` for ${BAN_RULES[action.rule].toLowerCase()}` : ""}. Staff note:{" "}
                    {action.reason}
                  </p>
                  {action.appeal?.answer && (
                    <p className="mt-2 text-fg-soft">Our answer: {action.appeal.answer}</p>
                  )}
                  {status === "pending" && (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={pill("action", "sm")}
                        onClick={() => answer(a, true)}
                      >
                        Let them back in
                      </button>
                      <button
                        type="button"
                        className={pill("ghost", "sm")}
                        onClick={() => answer(a, false)}
                      >
                        Keep the ban
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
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
