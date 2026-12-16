import { getDb } from "@/db/client";
import { hasSession } from "@/lib/auth";
import { exportData } from "@/settings/repo";
import { tokyoDay } from "@/notify/time";

/** The user's data as one JSON file. Browser session only: a leaked API token must not be able to read everything out. */
export async function GET(req: Request) {
  if (!hasSession(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const now = new Date();
  return new Response(JSON.stringify(await exportData(await getDb(), now), null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="atodeyaro-memo-${tokyoDay(now)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
