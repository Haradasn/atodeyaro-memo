import { eq } from "drizzle-orm";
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

/**
 * sortKey for `m` so it lands at its compareBase position among the unpinned memos,
 * between its actual neighbours in the full list (pinned memos never move).
 * `list` is the full open list in display order. If both neighbours share a key the
 * result equals that key (no re-spacing); ordering then falls back to createdAt, id.
 */
export function insertKey(list: Rankable[], m: Rankable, now: Date): number {
  const rest = list.filter((x) => x.id !== m.id);
  const nextIdx = rest.findIndex((x) => !isPinned(x, now) && compareBase(m, x, now) < 0);
  let prevIdx: number;
  let after: number;
  if (nextIdx >= 0) {
    after = nextIdx;
    prevIdx = nextIdx - 1;
  } else {
    let lastUnpinned = -1;
    rest.forEach((x, i) => {
      if (!isPinned(x, now)) lastUnpinned = i;
    });
    prevIdx = lastUnpinned >= 0 ? lastUnpinned : rest.length - 1;
    after = prevIdx + 1;
  }
  const prev = prevIdx >= 0 ? rest[prevIdx].sortKey : null;
  const next = after < rest.length ? rest[after].sortKey : null;
  return keyBetween(prev, next);
}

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
