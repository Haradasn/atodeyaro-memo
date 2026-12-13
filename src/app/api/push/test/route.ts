import { notifyCopy } from "@/copy/ja";
import { getDb } from "@/db/client";
import { hasSession } from "@/lib/auth";
import { pushConfigured, sendToAll } from "@/notify/push";

/** Sends a test notification to every registered device. `delivered` = how many accepted it. */
export async function POST(req: Request) {
  if (!hasSession(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!pushConfigured()) return Response.json({ error: "push_not_configured" }, { status: 503 });
  const delivered = await sendToAll(await getDb(), { title: notifyCopy.testTitle, body: notifyCopy.testBody, url: "/", tag: "test" }, new Date());
  return Response.json({ delivered });
}
