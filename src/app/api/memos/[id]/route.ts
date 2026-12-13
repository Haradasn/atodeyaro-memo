import { organizeAfterCreate, scheduleAfterResponse } from "@/ai/after-save";
import { getDb } from "@/db/client";
import { isAuthorized } from "@/lib/auth";
import { memoWithNotes } from "@/notes/repo";
import { releaseFields, setStatus, updateMemo } from "@/memos/repo";
import { isUuid, patchMemoSchema } from "@/memos/validate";

export const maxDuration = 60;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: "not_found" }, { status: 404 });
  const r = await memoWithNotes(await getDb(), id);
  return r ? Response.json(r) : Response.json({ error: "not_found" }, { status: 404 });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: "not_found" }, { status: 404 });
  const parsed = patchMemoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const { status, closedAt, release, ...edits } = parsed.data;
  const db = await getDb();
  const hasEdits = Object.values(edits).some((v) => v !== undefined);
  let memo = hasEdits ? await updateMemo(db, id, edits) : null;
  if (release && (memo || !hasEdits)) {
    memo = await releaseFields(db, id, release);
    if (memo) scheduleAfterResponse(() => organizeAfterCreate(id));
  }
  if (status && (memo || !(hasEdits || release))) memo = await setStatus(db, id, status, new Date(), closedAt ? new Date(closedAt) : undefined);
  return memo ? Response.json({ memo }) : Response.json({ error: "not_found" }, { status: 404 });
}
