import { z } from "zod";
import { getDb } from "@/db/client";
import { hasSession } from "@/lib/auth";
import { deleteSubscription, saveSubscription } from "@/notify/push";

const subscriptionSchema = z.object({
  endpoint: z.url().startsWith("https://").max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
const endpointSchema = z.object({ endpoint: z.string().min(1).max(2000) });

const unauthorized = () => Response.json({ error: "unauthorized" }, { status: 401 });

/** Registers this device's push subscription. Browser session only (the API token must not add devices). */
export async function POST(req: Request) {
  if (!hasSession(req)) return unauthorized();
  const parsed = subscriptionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  await saveSubscription(await getDb(), parsed.data);
  return Response.json({ ok: true }, { status: 201 });
}

export async function DELETE(req: Request) {
  if (!hasSession(req)) return unauthorized();
  const parsed = endpointSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  await deleteSubscription(await getDb(), parsed.data.endpoint);
  return Response.json({ ok: true });
}
