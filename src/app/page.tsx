import { HomeShell } from "@/home/HomeShell";

// No DB read here: the shell paints at once and fetches /api/memos on the client.
export default function Home() {
  return <HomeShell />;
}
