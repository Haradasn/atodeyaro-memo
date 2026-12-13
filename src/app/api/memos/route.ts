import { organizeAfterCreate, retryStaleOrganize, scheduleAfterResponse } from "@/ai/after-save";
import { getDb } from "@/db/client";
import { isAuthorized } from "@/lib/auth";
import { createMemo, listOpenMemos } from "@/memos/repo";
import { createMemoSchema } from "@/memos/validate";

// after() work (up to 5 parallel AI calls) shares this limit.
export const maxDuration = 60;

const unauthorized = () => Response.json({ error: "unauthorized" }, { status: 401 });

export async function POST(req: Request) {
  if (!isAuthorized(req)) return unauthorized();
  const parsed = createMemoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const { memo, created } = await createMemo(await getDb(), parsed.data);
  if (created) scheduleAfterResponse(() => organizeAfterCreate(memo.id));
  return Response.json({ memo }, { status: created ? 201 : 200 });
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) return unauthorized();
  const memos = await listOpenMemos(await getDb());
  scheduleAfterResponse(() => retryStaleOrganize());
  return Response.json({ memos });
}
