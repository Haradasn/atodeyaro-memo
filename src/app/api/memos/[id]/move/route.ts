import { z } from "zod";
import { getDb } from "@/db/client";
import { isAuthorized } from "@/lib/auth";
import { isUuid } from "@/memos/validate";
import { moveMemo } from "@/ranking/rank";

const bodySchema = z.object({ dir: z.enum(["up", "down"]) });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: "not_found" }, { status: 404 });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const memo = await moveMemo(await getDb(), id, parsed.data.dir, new Date());
  return memo ? Response.json({ memo }) : Response.json({ error: "not_found" }, { status: 404 });
}
