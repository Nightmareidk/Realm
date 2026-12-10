"use client";

import type { MyWarning } from "@realm/contracts";
import { useEffect, useState } from "react";
import { Dialog } from "@/components/dialog";
import { pill } from "@/components/pill";
import { api } from "@/lib/api";

/** Warnings from Realm's staff, shown once each. */
export function Warnings() {
  const [items, setItems] = useState<MyWarning[]>([]);
  useEffect(() => {
    api<{ items: MyWarning[] }>("/users/@me/warnings")
      .then((r) => setItems(r.items))
      .catch(() => {});
  }, []);
  const [w] = items;
  const seen = () => {
    if (!w) return;
    // Not marked as seen if this fails, so it comes back next time.
    api(`/users/@me/warnings/${w.id}/seen`, { method: "POST" }).catch(() => {});
    setItems((all) => all.slice(1));
  };
  return (
    <Dialog
      open={Boolean(w)}
      onClose={seen}
      title="You got a warning"
      lead={w ? `${w.rule}.${w.message ? ` ${w.message}` : ""}` : undefined}
    >
      <p className="text-fg-soft">If it happens again, your account may be banned.</p>
      <button type="button" onClick={seen} className={pill("action", "md", "mt-6 w-full")}>
        I understand
      </button>
    </Dialog>
  );
}
