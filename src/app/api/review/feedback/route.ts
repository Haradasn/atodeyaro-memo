import { z } from "zod";
import { getDb } from "@/db/client";
import { hasSession } from "@/lib/auth";
import { giveFeedback } from "@/review/repo";

const schema = z.object({ notificationId: z.uuid(), verdict: z.enum(["early", "right", "late"]) });

export async function POST(req: Request) {
  if (!hasSession(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const ok = await giveFeedback(await getDb(), parsed.data.notificationId, parsed.data.verdict);
  return ok ? Response.json({ ok: true }) : Response.json({ error: "not_found" }, { status: 404 });
}
