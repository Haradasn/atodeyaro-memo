import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { memos, type Memo } from "@/db/schema";
import { anthropicOrganizer, DEFAULT_CATEGORIES, OrganizeError, type Organized, type Organizer } from "@/ai/organize";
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

const MAX_ATTEMPTS = 3;

/**
 * Organizes one memo and saves the result. Never writes status or rawText, and never overwrites a
 * field named in userEdited. The memo's own row (organize fields + priorityReason + sortKey) is written
 * in ONE UPDATE guarded by "status, userEdited and the four editable columns unchanged since I read them"; if the user edited while
 * the AI was thinking the guard misses, and we re-read and recompute (so `done` never lacks a reason).
 * Neon-http has no transactions, so the only multi-statement part is the neighbour re-spacing, which runs
 * before that UPDATE and is harmless if it is repeated; it assumes a single writer (one user).
 */
export async function organizeMemo(db: Db, id: string, organizer: Organizer | null, now: Date): Promise<void> {
  const [first] = await db.select().from(memos).where(eq(memos.id, id));
  if (!first) return;

  if (!organizer) {
    await db
      .update(memos)
      .set({ organizeStatus: "skipped", priorityReason: reasonFor(toRankable(first), now) })
      .where(eq(memos.id, id));
    return;
  }

  let result: Organized;
  try {
    result = await organizer({ rawText: first.rawText, place: first.place, createdAt: first.createdAt, now, categories: DEFAULT_CATEGORIES });
  } catch (e) {
    // Log the cause only (never the memo text).
    const status = (e as { status?: number } | null)?.status;
    console.error("organize failed", id, e instanceof OrganizeError ? e.reason : ((e as Error)?.name ?? e), status ?? "");
    await db
      .update(memos)
      .set({ organizeStatus: "failed", organizeAttempts: sql`${memos.organizeAttempts} + 1` })
      .where(eq(memos.id, id));
    return;
  }

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const [memo] = attempt === 0 ? [first] : await db.select().from(memos).where(eq(memos.id, id));
    if (!memo) return;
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
      organizedAt: now,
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
        ),
      )
      .returning({ id: memos.id });
    if (done.length > 0) return;
  }
  // The memo kept changing under us: leave it for the list-time retry.
  await db.update(memos).set({ organizeStatus: "failed", organizeAttempts: sql`${memos.organizeAttempts} + 1` }).where(eq(memos.id, id));
}

let testOrganizer: Organizer | null | undefined;
/** Tests inject an organizer (null = AI off). undefined = back to the default. */
export function setOrganizerForTests(o: Organizer | null | undefined) {
  testOrganizer = o;
}

/** Deterministic stand-in for e2e (ORGANIZER=fake). Never touches the network. */
export const fakeOrganizer: Organizer = async ({ rawText }) => ({
  title: `${[...rawText].slice(0, 20).join("")}（整理済み）`,
  category: "その他",
  deadline: null,
  effortMinutes: 30,
  ambiguousTerms: [],
  clarifyQuestion: null,
});

export function currentOrganizer(): Organizer | null {
  if (testOrganizer !== undefined) return testOrganizer;
  if (process.env.ORGANIZER === "fake") {
    if (process.env.NODE_ENV === "production") console.warn("ORGANIZER=fake is set in production");
    return fakeOrganizer;
  }
  return anthropicOrganizer();
}
