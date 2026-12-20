import { z } from "zod";
import { organizeAfterCreate, scheduleAfterResponse } from "@/ai/after-save";
import { getDb } from "@/db/client";
import { hasSession } from "@/lib/auth";
import { ANSWER_MAX } from "@/memos/limits";
import { answerQuestion } from "@/review/repo";

const schema = z.object({ memoId: z.uuid(), answer: z.string().trim().min(1).max(ANSWER_MAX) });

/** Answers a night-review question; the memo is re-organized with the answer after the response. */
export async function POST(req: Request) {
  if (!hasSession(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const { memoId, answer } = parsed.data;
  if (!(await answerQuestion(await getDb(), memoId, answer, new Date()))) return Response.json({ error: "not_found" }, { status: 404 });
  scheduleAfterResponse(() => organizeAfterCreate(memoId));
  return Response.json({ ok: true });
}
