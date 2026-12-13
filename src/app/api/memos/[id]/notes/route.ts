import { scheduleAfterResponse, organizeAfterCreate } from "@/ai/after-save";
import { getDb } from "@/db/client";
import { isAuthorized } from "@/lib/auth";
import { addNote } from "@/notes/repo";
import { isUuid, noteSchema } from "@/memos/validate";

export const maxDuration = 60;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: "not_found" }, { status: 404 });
  const parsed = noteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const r = await addNote(await getDb(), id, parsed.data.text, parsed.data.idempotencyKey);
  if (!r) return Response.json({ error: "not_found" }, { status: 404 });
  if (r === "conflict") return Response.json({ error: "idempotency_conflict" }, { status: 409 });
  if (r.created || r.armed) scheduleAfterResponse(() => organizeAfterCreate(id));
  return Response.json({ memo: r.memo, notes: r.notes }, { status: r.created ? 201 : 200 });
}
