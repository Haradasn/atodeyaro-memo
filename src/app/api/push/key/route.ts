import { hasSession } from "@/lib/auth";
import { vapidConfig } from "@/notify/push";

/** The VAPID public key the browser subscribes with. 503 when the server has no push keys. */
export async function GET(req: Request) {
  if (!hasSession(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const vapid = vapidConfig();
  if (!vapid) return Response.json({ error: "push_not_configured" }, { status: 503 });
  return Response.json({ publicKey: vapid.publicKey });
}
