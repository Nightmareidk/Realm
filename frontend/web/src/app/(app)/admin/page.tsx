import type { Metadata } from "next";
import { AdminHome } from "@/features/admin/admin";

// Staff only, and never in search results.
export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };

export default function AdminPage() {
  return (
    <div className="mx-auto w-full max-w-[72rem] px-5 pt-6 pb-16 md:px-8">
      <AdminHome />
    </div>
  );
}
