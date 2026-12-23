"use client";

import { ShieldCheck } from "@phosphor-icons/react";
import type { AdminOverview, StaffRole } from "@realm/contracts";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { pill } from "@/components/pill";
import { ApiError, api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { Accounts } from "./accounts";
import { Appeals, Reports } from "./cases";
import { Feedback } from "./feedback";
import { Names, Record, Verification } from "./keeping";
import { Overview } from "./overview";
import { message, RANK, ROLES, Waiting } from "./shared";
import { Tracks } from "./tracks";

export type Tab =
  | "overview"
  | "reports"
  | "feedback"
  | "appeals"
  | "accounts"
  | "verification"
  | "names"
  | "music"
  | "record";

const TABS: { id: Tab; label: string; min: StaffRole }[] = [
  { id: "overview", label: "Overview", min: "support" },
  { id: "reports", label: "Reports", min: "moderator" },
  { id: "feedback", label: "Feedback", min: "moderator" },
  { id: "appeals", label: "Appeals", min: "admin" },
  { id: "accounts", label: "Accounts", min: "support" },
  { id: "verification", label: "Verification", min: "admin" },
  { id: "names", label: "Names", min: "admin" },
  { id: "music", label: "Music", min: "admin" },
  { id: "record", label: "Record", min: "admin" },
];

type Me = { role: StaffRole; twoStep: boolean };

/**
 * Realm's staff pages: what's waiting, reports, appeals, accounts, verification, famous names
 * kept back, the music library, and the record of every staff action. The server checks the role
 * on every request; this only shows what the role allows.
 */
export function AdminHome() {
  const [me, setMe] = useState<Me | "none" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const check = useCallback(() => {
    setError(null);
    api<Me>("/admin/me")
      .then(setMe)
      .catch((err) =>
        err instanceof ApiError && err.status === 404 ? setMe("none") : setError(message(err)),
      );
  }, []);
  useEffect(check, [check]);

  const ready = me !== null && me !== "none" && me.twoStep;
  const loadOverview = useCallback(() => {
    setOverviewError(null);
    api<AdminOverview>("/admin/overview")
      .then(setOverview)
      .catch((err) => setOverviewError(message(err)));
  }, []);
  useEffect(() => {
    if (ready) loadOverview();
  }, [ready, loadOverview]);

  // The section is in the address, so Back and a reload land where you were.
  useEffect(() => {
    const read = () => {
      const id = window.location.hash.slice(1);
      setTab(TABS.find((t) => t.id === id)?.id ?? "overview");
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const go = (t: Tab) => {
    window.location.hash = t;
    setTab(t);
  };
  const done = (m: string) => {
    setToast(m);
    loadOverview();
  };

  if (error || me === null) return <Waiting error={error} retry={check} />;
  if (me === "none") {
    return (
      <div className="rounded-2xl bg-surface-raised p-8">
        <h2 className="font-display text-xl font-bold text-fg">This page is for Realm's staff</h2>
        <p className="mt-2 text-fg-soft">
          If you should have access, ask Realm's owner to add you.
        </p>
      </div>
    );
  }
  if (!me.twoStep) return <TwoStepFirst />;

  const { role } = me;
  const tabs = TABS.filter((t) => RANK[role] >= RANK[t.min]);
  const shown = tabs.some((t) => t.id === tab) ? tab : "overview";
  const counts: Partial<Record<Tab, number>> = {
    reports: overview?.openReports,
    feedback: overview?.openFeedback,
    appeals: overview?.pendingAppeals,
    verification: overview?.pendingVerifications,
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <h1 className="font-display text-[1.9rem] leading-[1.1] font-bold tracking-[-0.025em] text-fg">
          Admin
        </h1>
        <span className="inline-flex items-center gap-1.5 text-[0.95rem] font-bold text-fg-soft">
          <ShieldCheck size={18} weight="fill" aria-hidden="true" className="text-accent" />
          {ROLES[role].name}
        </span>
      </div>

      <nav
        aria-label="Admin sections"
        className="-mx-5 mt-5 overflow-x-auto overflow-y-hidden [scrollbar-width:none] border-b border-line px-5 md:mx-0 md:px-0"
      >
        <ul className="flex gap-5">
          {tabs.map((t) => {
            const n = counts[t.id];
            return (
              <li key={t.id} className="shrink-0">
                <a
                  href={`#${t.id}`}
                  aria-current={shown === t.id ? "page" : undefined}
                  className={cx(
                    "flex h-12 items-center gap-2 border-b-2 font-bold whitespace-nowrap transition-colors duration-150",
                    shown === t.id
                      ? "border-accent text-fg"
                      : "border-transparent text-fg-soft hover:text-fg",
                  )}
                >
                  {t.label}
                  {n ? (
                    <span className="min-w-6 rounded-full bg-accent px-1.5 text-center text-[0.8rem] leading-6 text-on-accent tabular-nums">
                      {n}
                      <span className="sr-only"> waiting</span>
                    </span>
                  ) : null}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="mt-6">
        {shown === "overview" && (
          <Overview
            role={role}
            data={overview}
            error={overviewError}
            retry={loadOverview}
            onGo={go}
          />
        )}
        {shown === "accounts" && <Accounts role={role} onDone={done} />}
        {shown === "reports" && <Reports role={role} onDone={done} />}
        {shown === "feedback" && <Feedback role={role} onDone={done} />}
        {shown === "appeals" && <Appeals onDone={done} />}
        {shown === "verification" && <Verification onDone={done} />}
        {shown === "names" && <Names onDone={setToast} />}
        {shown === "music" && <Tracks onDone={setToast} />}
        {shown === "record" && <Record />}
      </div>
      {toast && <Toast key={toast} text={toast} onEnd={() => setToast(null)} />}
    </div>
  );
}

/** A popover, so it shows above any open dialog. */
function Toast({ text, onEnd }: { text: string; onEnd: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    const el = ref.current;
    el?.showPopover?.();
    const t = setTimeout(() => end.current(), 4000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div
      ref={ref}
      popover="manual"
      role="status"
      className="fixed inset-auto bottom-6 left-1/2 m-0 w-max max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-full bg-fg px-5 py-3 font-bold text-[var(--r-bg)]"
    >
      {text}
    </div>
  );
}

function TwoStepFirst() {
  return (
    <div className="max-w-[40rem] rounded-2xl bg-surface-raised p-8">
      <ShieldCheck size={36} weight="fill" aria-hidden="true" className="text-accent" />
      <h1 className="mt-4 font-display text-[1.6rem] font-bold text-fg">
        Turn on two-step sign-in first
      </h1>
      <p className="mt-2 text-fg-soft">
        Staff can ban people and see private reports, so signing in alone isn't enough. You need an
        authenticator app on your phone. It takes about two minutes.
      </p>
      <Link href="/settings/account" className={pill("action", "md", "mt-5")}>
        Set it up
      </Link>
    </div>
  );
}
