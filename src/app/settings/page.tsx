import { SettingsShell } from "@/settings/SettingsShell";

// No DB read here: the shell paints the device copy at once and fetches /api/settings on the client.
export default function Settings() {
  return <SettingsShell />;
}
