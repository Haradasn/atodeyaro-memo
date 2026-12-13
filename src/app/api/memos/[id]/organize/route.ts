import { organizeAfterCreate, scheduleAfterResponse } from "@/ai/after-save";
import { getDb } from "@/db/client";
import { isAuthorized } from "@/lib/auth";
import { getMemo, requestReorganize } from "@/memos/repo";
import { isUuid } from "@/memos/validate";

export const maxDuration = 60;

/** "もう一度": give the memo a fresh set of attempts and organize it again. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: "not_found" }, { status: 404 });
  const db = await getDb();
  if (!(await getMemo(db, id))) return Response.json({ error: "not_found" }, { status: 404 });
  await requestReorganize(db, id);
  scheduleAfterResponse(() => organizeAfterCreate(id));
  return Response.json({ memo: await getMemo(db, id) });
}
