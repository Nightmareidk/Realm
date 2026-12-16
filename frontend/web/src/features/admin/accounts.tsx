"use client";

import { CaretRight, MagnifyingGlass } from "@phosphor-icons/react";
import {
  type AccountAction,
  type AdminUser,
  type AdminUserDetail,
  BAN_RULES,
  type StaffRole,
  type VerifiedKind,
} from "@realm/contracts";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { pill, textLink } from "@/components/pill";
import { Avatar } from "@/features/spaces/person";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { PASSWORDS_ON } from "@/lib/public-config";
import {
  type Ask,
  AskDialog,
  Badge,
  Choices,
  day,
  inputClass,
  message,
  Nothing,
  RANK,
  ROLES,
  SanctionDialog,
  Sheet,
  useLoad,
  Waiting,
  WipeDialog,
  when,
} from "./shared";

type Filter = "all" | "verified" | "staff" | "suspended" | "warned";

export function Accounts({ role, onDone }: { role: StaffRole; onDone: (m: string) => void }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [items, setItems] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [again, setAgain] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` asks for the list again
  useEffect(() => {
    const stop = new AbortController();
    const t = setTimeout(() => {
      const params = new URLSearchParams({ filter, ...(q.trim() ? { q: q.trim() } : {}) });
      api<{ items: AdminUser[] }>(`/admin/users?${params}`, { signal: stop.signal })
        .then((r) => {
          setItems(r.items);
          setError(null);
        })
        .catch((err) => !stop.signal.aborted && setError(message(err)));
    }, 250);
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [q, filter, again]);
  const load = useCallback(() => setAgain((n) => n + 1), []);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative min-w-[15rem] flex-1">
          <span className="sr-only">Search accounts</span>
          <MagnifyingGlass
            size={18}
            weight="bold"
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-fg-soft"
          />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={
              role === "moderator"
                ? "Name or @username"
                : role === "support"
                  ? "Name, @username or their whole email"
                  : "Name, @username or email"
            }
            className={cx(inputClass, "h-11 pl-10")}
          />
        </label>
        <Choices
          label="Which accounts"
          value={filter}
          onChange={setFilter}
          options={[
            ["all", "All"],
            ["suspended", "Banned"],
            ["warned", "Warned"],
            ["verified", "Verified"],
            ["staff", "Staff"],
          ]}
        />
      </div>
      <div className="mt-4">
        {error || !items ? (
          <Waiting error={error} retry={load} />
        ) : items.length === 0 ? (
          <Nothing>Nobody matches that.</Nothing>
        ) : (
          <ul className="overflow-hidden rounded-2xl bg-surface-raised">
            {items.map((u) => (
              <li key={u.user.id} className="border-line not-first:border-t">
                <button
                  type="button"
                  onClick={() => setOpen(u.user.id)}
                  className="flex w-full items-center gap-3 p-3.5 text-left transition-colors duration-150 hover:bg-[color-mix(in_srgb,var(--r-text)_7%,transparent)]"
                >
                  <Avatar user={u.user} size={44} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="truncate font-bold text-fg">{u.user.displayName}</span>
                      <span className="truncate text-fg-soft">@{u.user.username}</span>
                      <Badges u={u} />
                    </span>
                    <span className="mt-0.5 block truncate text-[0.9rem] text-fg-soft">
                      {plural(u.followers, "follower")}, {plural(u.posts, "post")}, joined{" "}
                      {day(u.createdAt)}
                    </span>
                  </span>
                  <CaretRight
                    size={18}
                    weight="bold"
                    aria-hidden="true"
                    className="shrink-0 text-fg-soft"
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="sr-only" aria-live="polite">
        {items ? plural(items.length, "account") : ""}
      </p>
      {open && (
        <Account
          id={open}
          role={role}
          onClose={() => setOpen(null)}
          onDone={(m) => {
            onDone(m);
            load();
          }}
        />
      )}
    </div>
  );
}

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

function Badges({ u }: { u: AdminUser }) {
  return (
    <>
      {u.deletesAt && u.status === "suspended" ? (
        <Badge tone="red">Being deleted</Badge>
      ) : u.status === "suspended" ? (
        <Badge tone="red">Banned</Badge>
      ) : u.status === "deactivated" ? (
        <Badge>Switched off by them</Badge>
      ) : null}
      {u.warnings > 0 && <Badge tone="amber">{plural(u.warnings, "warning")}</Badge>}
      {u.staff && <Badge tone="mint">{ROLES[u.staff].name}</Badge>}
      {u.verified && <Badge tone="blue">Verified</Badge>}
      {u.teen && <Badge>Under 18</Badge>}
    </>
  );
}

type Doing = { kind: "warn" | "ban" | "wipe" } | { kind: "ask"; ask: Ask };

/** One account: who they are, what staff have done about them, and what you may do now. */
export function Account({
  id,
  role,
  onClose,
  onDone,
}: {
  id: string;
  role: StaffRole;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { data, error, load } = useLoad<AdminUserDetail>(`/admin/users/${id}`);
  const [doing, setDoing] = useState<Doing | null>(null);
  const u = data?.account;
  const done = (m: string) => {
    onDone(m);
    load();
  };
  const ask = (a: Ask) => setDoing({ kind: "ask", ask: a });
  const post = (path: string) => async (reason: string) => {
    await api(`/admin/users/${id}/${path}`, { body: { reason } });
  };
  const patch = async (body: Record<string, unknown>) => {
    await api(`/admin/users/${id}`, { method: "PATCH", body });
  };

  return (
    <>
      <Sheet title={u ? u.user.displayName : "Account"} side onClose={onClose}>
        <div className="mt-5">
          {!data || !u ? (
            <Waiting error={error} retry={load} />
          ) : (
            <Detail
              data={data}
              role={role}
              ask={ask}
              setDoing={setDoing}
              post={post}
              patch={patch}
            />
          )}
        </div>
      </Sheet>
      {u && (doing?.kind === "warn" || doing?.kind === "ban") && (
        <SanctionDialog
          kind={doing.kind}
          username={u.user.username}
          canForever={RANK[role] >= RANK.admin}
          run={(s) => api(`/admin/users/${id}/${doing.kind}`, { body: s })}
          onClose={() => setDoing(null)}
          onDone={done}
        />
      )}
      {u && doing?.kind === "wipe" && (
        <WipeDialog
          id={id}
          username={u.user.username}
          onClose={() => setDoing(null)}
          onDone={done}
        />
      )}
      {doing?.kind === "ask" && (
        <AskDialog ask={doing.ask} onClose={() => setDoing(null)} onDone={done} />
      )}
    </>
  );
}

function Detail({
  data: { account: u, history },
  role,
  ask,
  setDoing,
  post,
  patch,
}: {
  data: AdminUserDetail;
  role: StaffRole;
  ask: (a: Ask) => void;
  setDoing: (d: Doing) => void;
  post: (path: string) => (reason: string) => Promise<void>;
  patch: (body: Record<string, unknown>) => Promise<void>;
}) {
  const at = `@${u.user.username}`;
  const mine = RANK[role];
  const mod = mine >= RANK.moderator;
  const admin = mine >= RANK.admin;
  const owner = role === "owner";
  const banned = u.status === "suspended";
  const wiping = banned && u.deletesAt !== null;
  // Staff at your level or above are out of reach; the server says so too.
  const reach = !u.staff || RANK[u.staff] < mine;

  return (
    <>
      <div className="flex items-center gap-4">
        <Avatar user={u.user} size={64} />
        <div className="min-w-0">
          <p className="truncate text-fg-soft">{at}</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <Badges u={u} />
          </div>
          {u.status === "active" && (
            <a
              href={`/u/${u.user.username}`}
              className={cx(textLink, "mt-1.5 inline-block text-[0.92rem]")}
            >
              See their profile
            </a>
          )}
        </div>
      </div>

      {banned && (
        <p className="mt-5 rounded-2xl bg-[color-mix(in_srgb,var(--r-danger)_18%,var(--r-surface))] p-4 text-fg">
          {wiping && u.deletesAt
            ? `Everything is deleted on ${day(u.deletesAt)}.`
            : u.bannedUntil
              ? `Banned until ${when(u.bannedUntil)}. It ends by itself.`
              : "Banned for good, until someone lets them back in."}
        </p>
      )}

      <dl className="mt-5 grid grid-cols-3 gap-y-4 rounded-2xl bg-surface-raised p-4">
        <Fact label="Followers">{u.followers.toLocaleString()}</Fact>
        <Fact label="Posts">{u.posts.toLocaleString()}</Fact>
        <Fact label="Reports">{u.reportsAgainst.toLocaleString()}</Fact>
        <Fact label="Joined">{day(u.createdAt)}</Fact>
        <Fact label="Two-step">{u.twoStep ? "On" : "Off"}</Fact>
        <Fact label="Account">{u.accountKind === "business" ? "Business" : "Personal"}</Fact>
        {u.email && (
          <div className="col-span-3">
            <dt className="text-[0.85rem] text-fg-soft">Email</dt>
            <dd className="font-bold text-fg [overflow-wrap:anywhere]">
              {u.email}
              {u.emailVerified ? "" : " (not confirmed)"}
            </dd>
          </div>
        )}
      </dl>

      {!reach ? (
        <p className="mt-6 text-fg-soft">
          {at} is staff at your level or above, so you can't change their account.
        </p>
      ) : (
        <>
          {mod && (
            <Group title="Rules">
              {!banned && (
                <>
                  <Do
                    label="Warn them"
                    line="They keep their account"
                    onClick={() => setDoing({ kind: "warn" })}
                  />
                  <Do
                    label="Ban them"
                    line={admin ? "For a while, or for good" : "For up to 30 days"}
                    danger
                    onClick={() => setDoing({ kind: "ban" })}
                  />
                </>
              )}
              {banned && admin && (!wiping || owner) && (
                <Do
                  label="Let them back in"
                  line="Everything comes back as it was"
                  onClick={() =>
                    ask({
                      title: `Let ${at} back in?`,
                      line: "The ban ends now and they get an email.",
                      confirm: "Let them in",
                      run: post("unban"),
                    })
                  }
                />
              )}
              {banned && !wiping && admin && (
                <Do
                  label="Change the ban"
                  line="Make it longer, shorter or for good"
                  onClick={() => setDoing({ kind: "ban" })}
                />
              )}
              {wiping && owner && (
                <Do
                  label="Stop the deletion"
                  line="They stay banned, but nothing is deleted"
                  onClick={() =>
                    ask({
                      title: `Keep ${at}'s account?`,
                      line: "Nothing gets deleted. They stay banned until you let them back in.",
                      confirm: "Keep it",
                      run: post("wipe/stop"),
                    })
                  }
                />
              )}
              {!wiping && owner && !u.staff && (
                <Do
                  label="Delete the account"
                  line="Everything goes, after 30 days"
                  danger
                  onClick={() => setDoing({ kind: "wipe" })}
                />
              )}
              {banned && !admin && (
                <p className="p-4 text-fg-soft">Only admins can change or end a ban.</p>
              )}
            </Group>
          )}

          <Group title="Help them sign in">
            {PASSWORDS_ON && u.status === "active" && (
              <Do
                label="Send a password reset"
                line="A link goes to their email. You don't see it"
                onClick={() =>
                  ask({
                    title: `Send ${at} a password reset?`,
                    line: "They get an email with a link that works for an hour.",
                    confirm: "Send it",
                    run: post("reset-email"),
                  })
                }
              />
            )}
            <Do
              label="Sign out everywhere"
              line="Every phone and browser"
              onClick={() =>
                ask({
                  title: `Sign ${at} out everywhere?`,
                  line: "Use this if someone else got into their account.",
                  confirm: "Sign out",
                  run: post("sign-out"),
                })
              }
            />
          </Group>

          {admin && (
            <Group title="Account">
              {u.verified ? (
                <Do
                  label="Take the badge away"
                  onClick={() =>
                    ask({
                      title: `Remove ${at}'s badge?`,
                      line: "Their username stays theirs.",
                      confirm: "Remove badge",
                      run: (reason) => patch({ verified: null, reason }),
                    })
                  }
                />
              ) : (
                (
                  [
                    ["notable", "Verify as a notable person"],
                    ["business", "Verify as a business"],
                  ] satisfies [VerifiedKind, string][]
                ).map(([kind, label]) => (
                  <Do
                    key={kind}
                    label={label}
                    onClick={() =>
                      ask({
                        title: `${label}?`,
                        line: `The badge shows next to ${at} everywhere.`,
                        confirm: "Verify",
                        run: (reason) => patch({ verified: kind, reason }),
                      })
                    }
                  />
                ))
              )}
              <Do
                label="Change their username"
                onClick={() =>
                  ask({
                    title: `Change ${at}'s username`,
                    line: "A kept-back famous name only goes to a verified account.",
                    confirm: "Change it",
                    value: { label: "New username", initial: u.user.username },
                    run: (reason, username) => patch({ username, reason }),
                  })
                }
              />
            </Group>
          )}

          {owner && !banned && (
            <Group title="Staff role">
              {(["admin", "moderator", "support", null] as const)
                .filter((r) => r !== u.staff)
                .map((r) => (
                  <Do
                    key={r ?? "none"}
                    label={r ? `Make them ${ROLES[r].a}` : "Take them off the staff"}
                    line={r ? ROLES[r].can : "They lose these pages at once"}
                    onClick={() =>
                      ask({
                        title: r ? `Make ${at} ${ROLES[r].a}?` : `Take ${at} off the staff?`,
                        line: r
                          ? `${ROLES[r].can}. They need two-step sign-in before they can start.`
                          : "They lose these pages at once.",
                        confirm: r ? "Give the role" : "Take it away",
                        run: (reason) => patch({ staff: r, reason }),
                      })
                    }
                  />
                ))}
            </Group>
          )}
        </>
      )}

      <section className="mt-7">
        <h3 className="font-display text-[1.1rem] font-bold text-fg">History</h3>
        {history.length === 0 ? (
          <p className="mt-2 text-fg-soft">No warnings or bans. A clean record.</p>
        ) : (
          <ol className="mt-3 space-y-5">
            {history.map((h) => (
              <Past key={h.id} h={h} />
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-[0.85rem] text-fg-soft">{label}</dt>
      <dd className="font-bold text-fg">{children}</dd>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="font-display text-[1.1rem] font-bold text-fg">{title}</h3>
      <div className="mt-2 overflow-hidden rounded-2xl bg-surface-raised [&>*+*]:border-t [&>*+*]:border-line">
        {children}
      </div>
    </section>
  );
}

function Do({
  label,
  line,
  danger,
  onClick,
}: {
  label: string;
  line?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-150 hover:bg-[color-mix(in_srgb,var(--r-text)_7%,transparent)]"
    >
      <span className="min-w-0 flex-1">
        <span className={cx("block font-bold", danger ? "text-danger" : "text-fg")}>{label}</span>
        {line && <span className="block text-[0.9rem] text-fg-soft">{line}</span>}
      </span>
      <CaretRight size={16} weight="bold" aria-hidden="true" className="shrink-0 text-fg-soft" />
    </button>
  );
}

const PAST: Record<AccountAction["kind"], string> = {
  warning: "Warned",
  ban: "Banned",
  unban: "Let back in",
  wipe: "Set to be deleted",
  wipe_stopped: "Deletion stopped",
};

function Past({ h }: { h: AccountAction }) {
  const bad = h.kind === "ban" || h.kind === "wipe";
  return (
    <li className="flex gap-3">
      <span
        aria-hidden="true"
        className={cx(
          "mt-2 size-2.5 shrink-0 rounded-full",
          bad ? "bg-danger" : h.kind === "warning" ? "bg-[#ffb020]" : "bg-success",
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="font-bold text-fg">
          {PAST[h.kind]}
          {h.rule ? `: ${BAN_RULES[h.rule]}` : ""}
        </p>
        <p className="text-[0.9rem] text-fg-soft">
          {when(h.createdAt)}
          {h.by ? ` by @${h.by.username}` : ""}
          {h.kind === "ban" ? (h.until ? `, until ${when(h.until)}` : ", for good") : ""}
        </p>
        <p className="mt-1 text-fg">{h.reason}</p>
        {h.message && <p className="mt-1 text-fg-soft">Told them: {h.message}</p>}
        {h.kind === "warning" && !h.seenAt && (
          <p className="mt-1 text-[0.9rem] text-fg-soft">Not seen yet</p>
        )}
        {h.appeal && (
          <div className="mt-2 rounded-xl bg-surface-raised p-3">
            <p className="text-[0.9rem] font-bold text-fg">
              Their appeal (
              {h.appeal.status === "pending"
                ? "waiting"
                : h.appeal.status === "accepted"
                  ? "accepted"
                  : "turned down"}
              )
            </p>
            <p className="mt-1 whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
              {h.appeal.text}
            </p>
          </div>
        )}
      </div>
    </li>
  );
}

/** Opens an account from anywhere (a report, an appeal). */
export function AccountLink({ username, onClick }: { username: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={pill("ghost", "sm")}>
      Open @{username}
    </button>
  );
}
