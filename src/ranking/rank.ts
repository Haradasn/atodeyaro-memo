import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { events, memos } from "@/db/schema";
import { reasonCopy } from "@/copy/ja";
import { keyBetween } from "@/lib/sort-key";
import { listOpenMemos, type MemoDTO } from "@/memos/repo";

export type Rankable = {
  id: string;
  deadline: Date | null;
  effortMinutes: number | null;
  createdAt: Date;
  pinnedUntil: Date | null;
  sortKey: number;
};

const DAY_MS = 86_400_000;
const PIN_MS = 7 * DAY_MS;
const TOKYO_OFFSET_MS = 9 * 3_600_000;

/** Calendar day number in Asia/Tokyo (no DST, fixed +9h). */
const tokyoDay = (d: Date) => Math.floor((d.getTime() + TOKYO_OFFSET_MS) / DAY_MS);

export function isPinned(m: Pick<Rankable, "pinnedUntil">, now: Date): boolean {
  return m.pinnedUntil !== null && m.pinnedUntil.getTime() > now.getTime();
}

/** Deadline first (nearest, overdue included), then no-deadline by oldest. Ties: createdAt, id. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- `now` is part of the contract; the base rule is time-independent
export function compareBase(a: Rankable, b: Rankable, _now: Date): number {
  if (a.deadline && b.deadline) {
    const d = a.deadline.getTime() - b.deadline.getTime();
    if (d !== 0) return d;
  } else if (a.deadline) return -1;
  else if (b.deadline) return 1;
  const c = a.createdAt.getTime() - b.createdAt.getTime();
  if (c !== 0) return c;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function effortPhrase(min: number): string {
  if (min < 60) return reasonCopy.effortMinutes(min);
  if (min < 1440) {
    const h = Math.round((min / 60) * 2) / 2;
    if (h >= 24) return reasonCopy.effortDays(1);
    return reasonCopy.effortHours(Number.isInteger(h) ? String(h) : h.toFixed(1));
  }
  return reasonCopy.effortDays(Math.round(min / 1440));
}

export function reasonFor(m: Rankable, now: Date): string {
  const today = tokyoDay(now);
  let main: string;
  if (m.deadline) {
    const n = tokyoDay(m.deadline) - today;
    main = n === 0 ? reasonCopy.dueToday : n < 0 ? reasonCopy.overdue(-n) : reasonCopy.dueIn(n);
  } else {
    const age = today - tokyoDay(m.createdAt);
    main = age <= 0 ? reasonCopy.memoToday : reasonCopy.leftFor(age);
  }
  return m.effortMinutes === null ? main : [main, effortPhrase(m.effortMinutes)].join(reasonCopy.join);
}

const SHIFT = 2000;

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

export { SHIFT };

/** Moves a memo one place up/down in the open list, pins it for 7 days, records rank_adjusted. */
export async function moveMemo(db: Db, id: string, dir: "up" | "down", now: Date): Promise<MemoDTO | null> {
  const list = await listOpenMemos(db);
  const from = list.findIndex((m) => m.id === id);
  if (from < 0) return null;
  const to = dir === "up" ? from - 1 : from + 1;
  if (to < 0 || to >= list.length) return list[from];
  // Place just beyond the neighbour: between neighbour and the one after it (in the move direction).
  const neighbour = list[to];
  const beyond = list[dir === "up" ? to - 1 : to + 1] ?? null;
  const key =
    dir === "up" ? keyBetween(beyond?.sortKey ?? null, neighbour.sortKey) : keyBetween(neighbour.sortKey, beyond?.sortKey ?? null);
  const [row] = await db
    .update(memos)
    .set({ sortKey: key, pinnedUntil: new Date(now.getTime() + PIN_MS) })
    .where(eq(memos.id, id))
    .returning();
  if (!row) return null;
  await db.insert(events).values({ kind: "rank_adjusted", memoId: id, payload: { from, to } });
  return (await listOpenMemos(db)).find((m) => m.id === id) ?? null;
}

/**
 * The order the base rule gives, keeping pinned memos at their current positions: the unpinned memos are
 * sorted by compareBase and fill the remaining slots. `list` is the open list in display order.
 */
export function rerankOrder<T extends Rankable>(list: T[], now: Date): T[] {
  const free = list.filter((m) => !isPinned(m, now)).sort((a, b) => compareBase(a, b, now));
  let i = 0;
  return list.map((m) => (isPinned(m, now) ? m : free[i++]));
}

/** Re-sorts the whole open list (morning, before the notification). Keys become 1000, 2000, … in one UPDATE. */
export async function rerankAll(db: Db, now: Date): Promise<void> {
  const rows = await db.select().from(memos).where(eq(memos.status, "open")).orderBy(memos.sortKey, memos.createdAt, memos.id);
  if (rows.length === 0) return;
  const order = rerankOrder(rows, now);
  if (order.every((m, i) => m.id === rows[i].id && m.sortKey === (i + 1) * 1000)) return;
  const values = sql.join(
    order.map((m, i) => sql`(${m.id}::uuid, ${(i + 1) * 1000}::double precision)`),
    sql`, `,
  );
  await db.execute(
    sql`update ${memos} set sort_key = v.k from (values ${values}) as v(id, k) where ${memos.id} = v.id and ${memos.status} = 'open'`,
  );
}
