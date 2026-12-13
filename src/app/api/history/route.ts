import { z } from "zod";
import { getDb } from "@/db/client";
import { isAuthorized } from "@/lib/auth";
import { InvalidCursorError, listHistory } from "@/history/repo";

const querySchema = z.object({
  cursor: z.string().min(1).max(500).nullable(),
  q: z.string().trim().min(1).max(100).nullable(),
  kind: z.enum(["all", "done", "dropped"]),
  limit: z.coerce.number().int().min(1).max(100),
});

export async function GET(req: Request) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const sp = new URL(req.url).searchParams;
  const parsed = querySchema.safeParse({
    cursor: sp.get("cursor"),
    q: sp.get("q"),
    kind: sp.get("kind") ?? "all",
    limit: sp.get("limit") ?? "50",
  });
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  try {
    return Response.json(await listHistory(await getDb(), parsed.data, new Date()));
  } catch (e) {
    if (e instanceof InvalidCursorError) return Response.json({ error: "invalid" }, { status: 400 });
    throw e;
  }
}
