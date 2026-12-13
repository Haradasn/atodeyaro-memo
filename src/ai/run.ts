import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { memos, type Memo } from "@/db/schema";
import { DEFAULT_CATEGORIES, type Organized, type Organizer } from "@/ai/organize";
import { tokyoDate } from "@/ai/prompts/ja";
import { keyBetween } from "@/lib/sort-key";
import { compareBase, isPinned, reasonFor, type Rankable } from "@/ranking/rank";

const SHIFT = 2000;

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

/**
 * Where `m` goes among the open memos (`rest` = open list in display order, without `m`):
 * before the first unpinned memo that compareBase puts after it, else after the last unpinned one.
 * The key lies strictly between the two ACTUAL neighbours' keys. Manual positions (expired pins)
 * make the list not compareBase-sorted, and equal neighbour keys leave no room; in that case the
 * neighbour and everything after it (`shiftIds`) must move up by `SHIFT` first (a uniform shift keeps their order).
 */
export function placeInList(rest: Rankable[], m: Rankable, now: Date): { key: number; shiftIds: string[] } {
  let nextIdx = rest.findIndex((x) => !isPinned(x, now) && compareBase(m, x, now) < 0);
  if (nextIdx < 0) {
    let last = -1;
    rest.forEach((x, i) => {
      if (!isPinned(x, now)) last = i;
    });
    nextIdx = last + 1;
  }
  const prev = nextIdx > 0 ? rest[nextIdx - 1].sortKey : null;
  const next = nextIdx < rest.length ? rest[nextIdx].sortKey : null;
  const key = keyBetween(prev, next);
  if (prev !== null && next !== null && !(prev < key && key < next)) {
    const shiftIds = rest.slice(nextIdx).map((x) => x.id);
    return { key: keyBetween(prev, next + SHIFT), shiftIds };
  }
  return { key, shiftIds: [] };
}

/** `CASE WHEN 'field' = ANY(user_edited) THEN column ELSE value END` — never overwrites an edited field. */
const unlessEdited = <T>(field: string, column: unknown, value: T | null) =>
  sql`case when ${field} = any(${memos.userEdited}) then ${column} else ${value} end`;

/**
 * Organizes one memo and saves the result. Never writes status or rawText, and never overwrites a
 * field named in userEdited (checked inside the UPDATE, so an edit made while the AI was thinking wins).
 */
export async function organizeMemo(db: Db, id: string, organizer: Organizer | null, now: Date): Promise<void> {
  const [memo] = await db.select().from(memos).where(eq(memos.id, id));
  if (!memo) return;

  if (!organizer) {
    await db
      .update(memos)
      .set({ organizeStatus: "skipped", priorityReason: reasonFor(toRankable(memo), now) })
      .where(eq(memos.id, id));
    return;
  }

  let result: Organized;
  try {
    result = await organizer({ rawText: memo.rawText, place: memo.place, createdAt: memo.createdAt, now, categories: DEFAULT_CATEGORIES });
  } catch {
    await db
      .update(memos)
      .set({ organizeStatus: "failed", organizeAttempts: sql`${memos.organizeAttempts} + 1` })
      .where(eq(memos.id, id));
    return;
  }

  const deadline = acceptableDeadline(result.deadline, memo.createdAt);
  const [saved] = await db
    .update(memos)
    .set({
      title: unlessEdited("title", memos.title, result.title) as unknown as string,
      category: unlessEdited("category", memos.category, result.category) as unknown as string,
      deadline: unlessEdited("deadline", memos.deadline, deadline?.toISOString() ?? null) as unknown as Date,
      effortMinutes: unlessEdited("effortMinutes", memos.effortMinutes, result.effortMinutes) as unknown as number,
      ambiguousTerms: result.ambiguousTerms,
      clarifyQuestion: result.clarifyQuestion,
      organizeStatus: "done",
      organizedAt: now,
    })
    .where(eq(memos.id, id))
    .returning();
  if (!saved) return;

  const me = toRankable(saved);
  const patch: Partial<typeof memos.$inferInsert> = { priorityReason: reasonFor(me, now) };
  if (saved.status === "open" && !isPinned(me, now)) {
    const open = (await db.select().from(memos).where(eq(memos.status, "open")).orderBy(memos.sortKey, memos.createdAt, memos.id)).map(toRankable);
    const { key, shiftIds } = placeInList(open.filter((x) => x.id !== id), me, now);
    if (shiftIds.length > 0) {
      await db
        .update(memos)
        .set({ sortKey: sql`${memos.sortKey} + ${SHIFT}` })
        .where(and(eq(memos.status, "open"), inArray(memos.id, shiftIds)));
    }
    patch.sortKey = key;
  }
  await db.update(memos).set(patch).where(eq(memos.id, id));
}
