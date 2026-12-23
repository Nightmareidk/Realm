"use client";

import { CaretRight, CheckCircle } from "@phosphor-icons/react";
import type { AdminOverview, StaffRole } from "@realm/contracts";
import { cx } from "@/lib/cx";
import type { Tab } from "./admin";
import { RANK, Waiting } from "./shared";

export function Overview({
  role,
  data,
  error,
  retry,
  onGo,
}: {
  role: StaffRole;
  data: AdminOverview | null;
  error: string | null;
  retry: () => void;
  onGo: (t: Tab) => void;
}) {
  if (!data) return <Waiting error={error} retry={retry} />;
  const queue = (
    [
      ["reports", "moderator", data.openReports, "report to look at", "reports to look at"],
      ["feedback", "moderator", data.openFeedback, "message to read", "messages to read"],
      ["appeals", "admin", data.pendingAppeals, "appeal to answer", "appeals to answer"],
      [
        "verification",
        "admin",
        data.pendingVerifications,
        "person asking to be verified",
        "people asking to be verified",
      ],
    ] as const
  ).filter(([, min, n]) => RANK[role] >= RANK[min] && n > 0);

  return (
    <div className="space-y-8">
      {RANK[role] >= RANK.moderator && (
        <section aria-labelledby="waiting">
          <h2 id="waiting" className="font-display text-[1.2rem] font-bold text-fg">
            Waiting for you
          </h2>
          {queue.length === 0 ? (
            <p className="mt-3 flex items-center gap-2.5 rounded-2xl bg-surface-raised p-5 text-fg">
              <CheckCircle size={24} weight="fill" aria-hidden="true" className="text-success" />
              Nothing right now. You're all caught up.
            </p>
          ) : (
            <ul className="mt-3 overflow-hidden rounded-2xl bg-surface-raised">
              {queue.map(([tab, , n, one, many]) => (
                <li key={tab} className="border-line not-first:border-t">
                  <button
                    type="button"
                    onClick={() => onGo(tab)}
                    className="flex w-full items-center gap-4 p-4 text-left transition-colors duration-150 hover:bg-[color-mix(in_srgb,var(--r-text)_7%,transparent)]"
                  >
                    <span className="min-w-10 text-center font-display text-[1.7rem] leading-none font-bold text-accent tabular-nums">
                      {n}
                    </span>
                    <span className="flex-1 font-bold text-fg">{n === 1 ? one : many}</span>
                    <CaretRight
                      size={18}
                      weight="bold"
                      aria-hidden="true"
                      className="text-fg-soft"
                    />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <SignUps days={data.signups} />

      <section aria-labelledby="realm-now">
        <h2 id="realm-now" className="font-display text-[1.2rem] font-bold text-fg">
          Realm now
        </h2>
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-5 rounded-2xl bg-surface-raised p-5 sm:grid-cols-4">
          <Figure label="Accounts" n={data.users} />
          <Figure label="Posts" n={data.posts} />
          <Figure label="Banned" n={data.suspended} />
          <Figure label="Being deleted" n={data.wiping} />
        </dl>
      </section>
    </div>
  );
}

function Figure({ label, n }: { label: string; n: number }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="text-[0.92rem] text-fg-soft">{label}</dt>
      <dd className="font-display text-[1.7rem] leading-tight font-bold text-fg tabular-nums">
        {n.toLocaleString()}
      </dd>
    </div>
  );
}

const short = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/** New accounts for two weeks: one bar a day, today's in full colour. */
function SignUps({ days }: { days: AdminOverview["signups"] }) {
  const top = Math.max(1, ...days.map((d) => d.n));
  const total = days.reduce((sum, d) => sum + d.n, 0);
  return (
    <section aria-labelledby="sign-ups" className="rounded-2xl bg-surface-raised p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 id="sign-ups" className="font-display text-[1.2rem] font-bold text-fg">
          New people
        </h2>
        <p className="text-[0.95rem] text-fg-soft">{total.toLocaleString()} in the last 14 days</p>
      </div>
      <ol className="mt-5 flex h-40 items-stretch gap-1 sm:gap-2">
        {days.map((d, i) => {
          const today = i === days.length - 1;
          return (
            <li key={d.day} className="group flex min-w-0 flex-1 flex-col justify-end text-center">
              <span className="sr-only">
                {short(d.day)}: {d.n} new
              </span>
              <span
                aria-hidden="true"
                className={cx(
                  "text-[0.8rem] font-bold text-fg tabular-nums",
                  d.n === 0 && "opacity-0 group-hover:opacity-100",
                )}
              >
                {d.n}
              </span>
              <span
                aria-hidden="true"
                className={cx(
                  "mx-auto mt-1 block w-full max-w-9 rounded-t-[4px]",
                  today
                    ? "bg-accent"
                    : "bg-[color-mix(in_srgb,var(--r-accent)_45%,var(--r-surface-raised))] group-hover:bg-accent",
                )}
                style={{
                  height: `max(3px, ${(d.n / top) * 100}%)`,
                  maxHeight: "calc(100% - 3rem)",
                }}
              />
              <span
                aria-hidden="true"
                className={cx(
                  "border-t border-line pt-1.5 text-[0.75rem] whitespace-nowrap text-fg-soft",
                  i % 2 === 0 && !today && "max-sm:invisible",
                )}
              >
                {today ? "Today" : short(d.day).replace(/\D+/g, "")}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
