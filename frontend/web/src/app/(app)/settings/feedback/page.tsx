import type { Metadata } from "next";
import { FeedbackForm } from "@/features/settings/feedback-form";
import { SettingsPlace } from "@/features/settings/settings-place";

export const metadata: Metadata = { title: "Send feedback" };

export default function FeedbackPage() {
  return (
    <SettingsPlace
      title="Send feedback"
      lead="Write to the people running Realm: a child safety concern, a problem or an idea."
    >
      <FeedbackForm />
    </SettingsPlace>
  );
}
