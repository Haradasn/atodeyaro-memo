import { getDb } from "@/db/client";
import { hasSession } from "@/lib/auth";
import { settingsOverview, settingsPatchSchema, updateSettings } from "@/settings/repo";

const noStore = { "Cache-Control": "no-store" };
const unauthorized = () => Response.json({ error: "unauthorized" }, { status: 401 });

/** Settings, the shortcut's last arrival and the passkeys. Browser session only (the API token is for saving memos). */
export async function GET(req: Request) {
  if (!hasSession(req)) return unauthorized();
  return Response.json(await settingsOverview(await getDb()), { headers: noStore });
}

export async function PATCH(req: Request) {
  if (!hasSession(req)) return unauthorized();
  const parsed = settingsPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const settings = await updateSettings(await getDb(), parsed.data);
  if (!settings) return Response.json({ error: "invalid" }, { status: 400 });
  return Response.json({ settings }, { headers: noStore });
}
