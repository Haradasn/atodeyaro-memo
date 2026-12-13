import { HistoryShell } from "@/history/HistoryShell";

// No DB read here: the shell paints the device copy at once and fetches /api/history on the client.
export default function History() {
  return <HistoryShell />;
}
