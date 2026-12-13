import { and, asc, desc, eq, gte, isNotNull, lt, ne, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { clarifications, events, memos, notifications } from "@/db/schema";
import { categoryOrder, copy } from "@/copy/ja";
import type { Candidater } from "@/ai/candidates";
import { listOpenMemos, requestedAtNotBackwards, type MemoDTO } from "@/memos/repo";
import { inferVerdict, nextFactor, type Verdict } from "@/notify/plan";
import { getSettings, setReminderFactor } from "@/notify/settings";
import { MAX_QUESTIONS } from "@/notify/tick";
import { atTokyo, DAY_MS, tokyoDay } from "@/notify/time";

/** A question is asked on at most this many days; then it stops (the memo keeps its 「?」). */
export const MAX_ASKED_DAYS = 3;
const FEEDBACK_LOOKBACK_MS = 14 * DAY_MS;
const RECENT_TITLES = 30;

export type ReviewQuestion = { memoId: string; question: string; candidates: string[]; title: string; rawText: string };
export type ReviewFeedback = { notificationId: string; memoTitle: string; sentAt: string };
export type ReviewData = {
  questions: ReviewQuestion[];
  top: MemoDTO[];
  rest: { total: number; byCategory: { name: string; count: number }[] };
  feedback: ReviewFeedback | null;
};

async function recentTitles(db: Db, exceptId: string, now: Date): Promise<string[]> {
  const rows = await db
    .select({ title: memos.title, rawText: memos.rawText })
    .from(memos)
    .where(
      and(
        ne(memos.id, exceptId),
        sql`(${memos.status} = 'open' or coalesce(${memos.doneAt}, ${memos.droppedAt}) > ${new Date(now.getTime() - FEEDBACK_LOOKBACK_MS).toISOString()}::timestamptz)`,
      ),
    )
    .orderBy(desc(memos.createdAt))
    .limit(RECENT_TITLES);
  return rows.map((r) => r.title ?? r.rawText);
}

/**
 * Up to 2 questions for tonight, oldest memo first. Showing a question counts as asking it that day; a question
 * already asked on MAX_ASKED_DAYS days is given up instead. New questions get their answer candidates once.
 */
async function pickQuestions(db: Db, now: Date, candidater: Candidater | null): Promise<ReviewQuestion[]> {
  const today = tokyoDay(now);
  const rows = await db
    .select({ memo: memos, clar: clarifications })
    .from(memos)
    .leftJoin(clarifications, eq(clarifications.memoId, memos.id))
    .where(
      and(
        eq(memos.status, "open"),
        isNotNull(memos.clarifyQuestion),
        sql`(${clarifications.id} is null or ${clarifications.status} = 'pending')`,
      ),
    )
    .orderBy(asc(memos.createdAt), asc(memos.id));
  const out: ReviewQuestion[] = [];
  for (const { memo, clar } of rows) {
    if (out.length >= MAX_QUESTIONS) break;
    const question = memo.clarifyQuestion!;
    let candidates = clar?.candidates ?? [];
    if (!clar) {
      candidates = candidater ? await candidater({ question, rawText: memo.rawText, recentTitles: await recentTitles(db, memo.id, now) }) : [];
      await db
        .insert(clarifications)
        .values({ memoId: memo.id, question, candidates, firstAskedOn: today, lastAskedOn: today })
        .onConflictDoNothing({ target: clarifications.memoId });
    } else if (clar.lastAskedOn !== today) {
      if (clar.askedDays >= MAX_ASKED_DAYS) {
        await db.update(clarifications).set({ status: "given_up" }).where(eq(clarifications.id, clar.id));
        continue;
      }
      await db
        .update(clarifications)
        .set({ askedDays: sql`${clarifications.askedDays} + 1`, lastAskedOn: today })
        .where(eq(clarifications.id, clar.id));
    }
    out.push({ memoId: memo.id, question, candidates, title: memo.title ?? memo.rawText, rawText: memo.rawText });
  }
  return out;
}

async function recordFeedback(db: Db, n: { id: string; memoId: string | null }, verdict: Verdict | "skip", inferred: boolean) {
  await db
    .update(notifications)
    .set({ payload: sql`${notifications.payload} || ${JSON.stringify({ feedback: verdict, inferred })}::jsonb` })
    .where(eq(notifications.id, n.id));
  if (verdict === "skip" || !n.memoId) return;
  await db.insert(events).values({ kind: "reminder_feedback", memoId: n.memoId, payload: { verdict, inferred, notificationId: n.id } });
  const s = await getSettings(db);
  await setReminderFactor(db, nextFactor(s.reminderFactor, verdict));
}

/**
 * Settles what the user's actions already tell about past reminders, and returns one (at most) whose timing only
 * the user can judge. Only reminders sent before today, within two weeks.
 */
async function pickFeedback(db: Db, now: Date): Promise<ReviewFeedback | null> {
  const rows = await db
    .select({ n: notifications, memo: memos })
    .from(notifications)
    .innerJoin(memos, eq(memos.id, notifications.memoId))
    .where(
      and(
        eq(notifications.kind, "reminder"),
        eq(notifications.status, "sent"),
        isNotNull(notifications.sentAt),
        lt(notifications.sentAt, atTokyo(tokyoDay(now), "00:00")),
        gte(notifications.sentAt, new Date(now.getTime() - FEEDBACK_LOOKBACK_MS)),
        sql`not (${notifications.payload} ? 'feedback')`,
      ),
    )
    .orderBy(asc(notifications.sentAt));
  let ask: ReviewFeedback | null = null;
  for (const { n, memo } of rows) {
    const deadline = typeof n.payload.deadline === "string" ? new Date(n.payload.deadline) : memo.deadline;
    if (!deadline) {
      await recordFeedback(db, n, "skip", true);
      continue;
    }
    const v = inferVerdict({ sentAt: n.sentAt!, deadline }, memo, now);
    if (v === "wait") continue;
    if (v === null) ask ??= { notificationId: n.id, memoTitle: memo.title ?? memo.rawText, sentAt: n.sentAt!.toISOString() };
    else await recordFeedback(db, n, v, true);
  }
  return ask;
}

export async function loadReview(db: Db, now: Date, candidater: Candidater | null): Promise<ReviewData> {
  const questions = await pickQuestions(db, now, candidater);
  const feedback = await pickFeedback(db, now);
  const open = await listOpenMemos(db);
  const rest = open.slice(3);
  const byCategory = categoryOrder
    .map((name) => ({ name, count: rest.filter((m) => (categoryOrder.find((c) => c === m.category) ?? copy.fallbackCategory) === name).length }))
    .filter((c) => c.count > 0);
  return { questions, top: open.slice(0, 3), rest: { total: rest.length, byCategory }, feedback };
}

/** Saves the answer and clears the memo's ambiguity; the caller re-organizes the memo afterwards. false = nothing to answer. */
export async function answerQuestion(db: Db, memoId: string, answer: string, now: Date): Promise<boolean> {
  const done = await db
    .update(clarifications)
    .set({ answer, status: "answered", answeredAt: now })
    .where(and(eq(clarifications.memoId, memoId), eq(clarifications.status, "pending")))
    .returning({ id: clarifications.id });
  if (done.length === 0) return false;
  // Same path as a note: attempts back to 0 and organize_requested_at moved on, so a run that is already
  // in flight (or the list-time retry) re-organizes with the answer.
  await db
    .update(memos)
    .set({ ambiguousTerms: [], clarifyQuestion: null, organizeAttempts: 0, organizeRequestedAt: requestedAtNotBackwards(now) })
    .where(eq(memos.id, memoId));
  return true;
}

/** The user's 「早すぎ／ちょうど／遅すぎ」. false when that reminder has no open question. */
export async function giveFeedback(db: Db, notificationId: string, verdict: Verdict): Promise<boolean> {
  const [n] = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.id, notificationId), eq(notifications.kind, "reminder"), sql`not (${notifications.payload} ? 'feedback')`));
  if (!n) return false;
  await recordFeedback(db, n, verdict, false);
  return true;
}
