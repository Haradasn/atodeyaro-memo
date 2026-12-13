import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { clarifications, memoNotes, memos, type Memo } from "@/db/schema";
import { anthropicOrganizer, DEFAULT_CATEGORIES, OrganizeError, type Organized, type Organizer } from "@/ai/organize";
import { tokyoDate } from "@/ai/prompts/ja";
import { isPinned, placeInList, reasonFor, SHIFT, type Rankable } from "@/ranking/rank";

const toRankable = (m: Memo): Rankable => ({
  id: m.id,
  deadline: m.deadline,
  effortMinutes: m.effortMinutes,
  createdAt: m.createdAt,
  pinnedUntil: m.pinnedUntil,
  sortKey: m.sortKey,
});

/** YYYY-MM-DD -> 23:59 Asia/Tokyo (= 14:59Z). null when it is not a real calendar date. */
function deadlineFromDate(s: string | null): Date | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T23:59:00+09:00`);
  return Number.isNaN(d.getTime()) || tokyoDate(d) !== s ? null : d;
}

/** A deadline before the day the memo was made can only be a misreading. */
function acceptableDeadline(s: string | null, createdAt: Date): Date | null {
  const d = deadlineFromDate(s);
  return d && tokyoDate(d) >= tokyoDate(createdAt) ? d : null;
}

const MAX_ATTEMPTS = 3;

/** A reorganize failure must not demote an already organized memo: only a not-yet-done memo becomes failed. */
const failUnlessDone = (db: Db, id: string) =>
  db
    .update(memos)
    .set({ organizeStatus: "failed" })
    .where(and(eq(memos.id, id), sql`${memos.organizeStatus} <> 'done'`));

const sameInstant = (col: typeof memos.organizeRequestedAt, d: Date | null) =>
  sql`${col} is not distinct from ${d?.toISOString() ?? null}::timestamptz`;

/**
 * Organizes one memo and saves the result. Never writes status or rawText, and never overwrites a
 * field named in userEdited. The memo's own row (organize fields + priorityReason + sortKey) is written
 * in ONE UPDATE guarded by "status, userEdited and the four editable columns, pinnedUntil and sortKey unchanged since I read them"; if the user edited while
 * the AI was thinking the guard misses, and we re-read and recompute (so `done` never lacks a reason).
 * Neon-http has no transactions, so the only multi-statement part is the neighbour re-spacing, which runs
 * before that UPDATE and is harmless if it is repeated; it assumes a single writer (one user).
 *
 * Notes: the organizer sees the memo's notes (oldest first). organizedAt is the organize_requested_at the run
 * started from (now when none), and the guard also pins organize_requested_at: a note that arrives mid-run
 * makes the guard miss, and the loop re-reads and asks the organizer again with the new notes. A reorganize
 * that fails leaves a done memo `done` (it stays "reorganizing" for the list-time retry).
 */
/** One organize call can take ~40s (20s timeout + 1 retry): re-ask only while that still fits in the route's 60s. */
const REASK_BUDGET_MS = 15_000;
/** The organizer sees at most this many notes (the newest), so the prompt stays bounded. */
export const MAX_PROMPT_NOTES = 20;

export async function organizeMemo(db: Db, id: string, organizer: Organizer | null, now: Date): Promise<void> {
  const startedAt = Date.now();
  const [first] = await db.select().from(memos).where(eq(memos.id, id));
  if (!first) return;

  if (!organizer) {
    await db
      .update(memos)
      .set({
        organizeStatus: sql`case when ${memos.organizeStatus} = 'done' then 'done' else 'skipped' end`,
        priorityReason: reasonFor(toRankable(first), now),
        // Nothing will ever organize this memo: clear "reorganizing" instead of leaving it on forever.
        ...(first.organizeRequestedAt ? { organizedAt: first.organizeRequestedAt } : {}),
      })
      .where(eq(memos.id, id));
    return;
  }

  const organizeFor = async (memo: Memo): Promise<Organized | null> => {
    const notes = await db.select().from(memoNotes).where(eq(memoNotes.memoId, id)).orderBy(asc(memoNotes.createdAt), asc(memoNotes.id));
    // The night review's answer, if the user gave one: once answered, the memo is no longer ambiguous.
    const [answered] = await db
      .select({ question: clarifications.question, answer: clarifications.answer })
      .from(clarifications)
      .where(and(eq(clarifications.memoId, id), eq(clarifications.status, "answered")));
    const clarification = answered?.answer ? { question: answered.question, answer: answered.answer } : null;
    try {
      const out = await organizer({
        rawText: memo.rawText,
        place: memo.place,
        createdAt: memo.createdAt,
        now,
        categories: DEFAULT_CATEGORIES,
        notes: notes.slice(-MAX_PROMPT_NOTES).map((n) => ({ text: n.text, createdAt: n.createdAt })),
        clarification,
      });
      return clarification ? { ...out, ambiguousTerms: [], clarifyQuestion: null } : out;
    } catch (e) {
      // Log the cause only (never the memo text).
      const status = (e as { status?: number } | null)?.status;
      console.error("organize failed", id, e instanceof OrganizeError ? e.reason : ((e as Error)?.name ?? e), status ?? "");
      await failUnlessDone(db, id);
      return null;
    }
  };

  let result = await organizeFor(first);
  if (!result) return;
  let resultFor = first.organizeRequestedAt;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const [memo] = attempt === 0 ? [first] : await db.select().from(memos).where(eq(memos.id, id));
    if (!memo) return;
    if (memo.organizeRequestedAt?.getTime() !== resultFor?.getTime()) {
      // A note (or "organize again") arrived while the AI was thinking: ask again with what is there now,
      // unless the run is already long - then leave it reorganizing for the list-time retry.
      if (Date.now() - startedAt > REASK_BUDGET_MS) return;
      result = await organizeFor(memo);
      if (!result) return;
      resultFor = memo.organizeRequestedAt;
    }
    const edited = new Set<string>(memo.userEdited);
    const merged = {
      title: edited.has("title") ? memo.title : result.title,
      category: edited.has("category") ? memo.category : result.category,
      deadline: edited.has("deadline") ? memo.deadline : acceptableDeadline(result.deadline, memo.createdAt),
      effortMinutes: edited.has("effortMinutes") ? memo.effortMinutes : result.effortMinutes,
    };
    const me = { ...toRankable(memo), deadline: merged.deadline, effortMinutes: merged.effortMinutes };
    // Only AI-owned fields are written: a field named in userEdited is never part of the SET,
    // so it cannot be clobbered. The user-owned values still feed priorityReason, which is why the
    // guard below also pins all four editable columns to what we read.
    const set: Partial<typeof memos.$inferInsert> = {
      ambiguousTerms: result.ambiguousTerms,
      clarifyQuestion: result.clarifyQuestion,
      organizeStatus: "done",
      organizedAt: memo.organizeRequestedAt ?? now,
      priorityReason: reasonFor(me, now),
    };
    if (!edited.has("title")) set.title = merged.title;
    if (!edited.has("category")) set.category = merged.category;
    if (!edited.has("deadline")) set.deadline = merged.deadline;
    if (!edited.has("effortMinutes")) set.effortMinutes = merged.effortMinutes;
    if (memo.status === "open" && !isPinned(me, now)) {
      const open = (await db.select().from(memos).where(eq(memos.status, "open")).orderBy(memos.sortKey, memos.createdAt, memos.id)).map(toRankable);
      const { key, shiftIds } = placeInList(open.filter((x) => x.id !== id), me, now);
      if (shiftIds.length > 0) {
        await db
          .update(memos)
          .set({ sortKey: sql`${memos.sortKey} + ${SHIFT}` })
          .where(and(eq(memos.status, "open"), inArray(memos.id, shiftIds)));
      }
      set.sortKey = key;
    }
    const done = await db
      .update(memos)
      .set(set)
      .where(
        and(
          eq(memos.id, id),
          eq(memos.status, memo.status),
          sql`array_to_string(${memos.userEdited}, ',') = ${memo.userEdited.join(",")}`,
          sql`${memos.title} is not distinct from ${memo.title}::text`,
          sql`${memos.category} is not distinct from ${memo.category}::text`,
          sql`${memos.deadline} is not distinct from ${memo.deadline?.toISOString() ?? null}::timestamptz`,
          sql`${memos.effortMinutes} is not distinct from ${memo.effortMinutes}::integer`,
          sql`${memos.pinnedUntil} is not distinct from ${memo.pinnedUntil?.toISOString() ?? null}::timestamptz`,
          eq(memos.sortKey, memo.sortKey),
          sameInstant(memos.organizeRequestedAt, memo.organizeRequestedAt),
        ),
      )
      .returning({ id: memos.id });
    if (done.length > 0) return;
  }
  // The memo kept changing under us: leave it for the list-time retry.
  await failUnlessDone(db, id);
}

let testOrganizer: Organizer | null | undefined;
/** Tests inject an organizer (null = AI off). undefined = back to the default. */
export function setOrganizerForTests(o: Organizer | null | undefined) {
  testOrganizer = o;
}

/** Deterministic stand-in for e2e (ORGANIZER=fake). Never touches the network. */
export const fakeOrganizer: Organizer = async ({ rawText, clarification }) => {
  // 「例の」 makes the memo ambiguous (until it is answered), so e2e can reach the night review's questions.
  const ambiguous = !clarification && rawText.includes("例の");
  return {
    title: clarification ? `${[...clarification.answer].slice(0, 20).join("")}（回答済み）` : `${[...rawText].slice(0, 20).join("")}（整理済み）`,
    category: "その他",
    deadline: null,
    effortMinutes: 30,
    ambiguousTerms: ambiguous ? ["例の"] : [],
    clarifyQuestion: ambiguous ? `「${rawText}」の「例の」って、どれのこと？` : null,
  };
};

export function currentOrganizer(): Organizer | null {
  if (testOrganizer !== undefined) return testOrganizer;
  if (process.env.ORGANIZER === "fake") {
    if (process.env.NODE_ENV === "production") console.warn("ORGANIZER=fake is set in production");
    return fakeOrganizer;
  }
  return anthropicOrganizer();
}
