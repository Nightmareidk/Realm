import type { Metadata } from "next";
import { SessionsList } from "@/features/settings/sessions-list";
import { SettingsPlace } from "@/features/settings/settings-place";
import { PASSWORDS_ON } from "@/lib/public-config";

export const metadata: Metadata = { title: "Devices" };

export default function DevicesPage() {
  return (
    <SettingsPlace
      title="Devices"
      lead={`Everywhere you're signed in. If you don't recognise a device, sign it out${PASSWORDS_ON ? " and change your password" : ", then check your email account is safe"}.`}
    >
      <SessionsList />
    </SettingsPlace>
  );
}
