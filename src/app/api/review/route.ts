import { currentCandidater } from "@/ai/candidates";
import { getDb } from "@/db/client";
import { hasSession } from "@/lib/auth";
import { loadReview } from "@/review/repo";

// Candidate answers may call the AI once per new question.
export const maxDuration = 30;

/** Tonight's review: questions, tomorrow's three with the rest counted, and at most one reminder to judge. */
export async function GET(req: Request) {
  if (!hasSession(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  return Response.json(await loadReview(await getDb(), new Date(), currentCandidater()));
}
