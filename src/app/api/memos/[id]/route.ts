import { getDb } from "@/db/client";
import { isAuthorized } from "@/lib/auth";
import { setStatus, updateMemo } from "@/memos/repo";
import { isUuid, patchMemoSchema } from "@/memos/validate";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: "not_found" }, { status: 404 });
  const parsed = patchMemoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const { status, closedAt, ...edits } = parsed.data;
  const db = await getDb();
  const hasEdits = Object.values(edits).some((v) => v !== undefined);
  let memo = hasEdits ? await updateMemo(db, id, edits) : null;
  if (status && (memo || !hasEdits)) memo = await setStatus(db, id, status, new Date(), closedAt ? new Date(closedAt) : undefined);
  return memo ? Response.json({ memo }) : Response.json({ error: "not_found" }, { status: 404 });
}
