import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { pushSubscriptions } from "@/db/schema";
import { hasSession } from "@/lib/auth";

const bodySchema = z.object({ endpoint: z.string().min(1).max(2000) });

/** When a notification last reached this device (null when it is not registered or nothing arrived yet). */
export async function POST(req: Request) {
  if (!hasSession(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const [row] = await (await getDb())
    .select({ at: pushSubscriptions.lastSuccessAt })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, parsed.data.endpoint));
  return Response.json({ lastSuccessAt: row?.at?.toISOString() ?? null }, { headers: { "Cache-Control": "no-store" } });
}
