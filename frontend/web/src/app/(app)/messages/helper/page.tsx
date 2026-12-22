import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { MessagesView } from "@/features/messages/messages-view";
import { COURSE_DEMO } from "@/lib/public-config";

export const metadata: Metadata = { title: "Realm Helper", robots: { index: false } };

/** For the course, remove after it: Realm Helper, only while NEXT_PUBLIC_COURSE_DEMO is "on". */
export default function HelperPage() {
  if (!COURSE_DEMO) notFound();
  return (
    <Suspense>
      <MessagesView helper />
    </Suspense>
  );
}
