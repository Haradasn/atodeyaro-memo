import { and, desc, eq, ne, sql, type SQL } from "drizzle-orm";
import type { Db } from "@/db/client";
import { memos } from "@/db/schema";

export type HistoryKind = "all" | "done" | "dropped";

export type HistoryItem = {
  id: string;
  title: string | null;
  rawText: string;
  category: string | null;
  status: "done" | "dropped";
  closedAt: string;
  createdAt: string;
};

export type WeekStats = {
  weekStart: string;
  done: number;
  dropped: number;
  lastWeekDone: number;
  byCategory: { name: string; done: number }[];
  medianDaysToDone: number | null;
};

export class InvalidCursorError extends Error {
  constructor() {
    super("invalid");
  }
}

const JST_MS = 9 * 3600_000;
const DAY_MS = 86_400_000;
const OTHER = "その他";
const CATEGORY_ORDER = ["仕事", "家", "趣味", OTHER];

/** Monday 00:00 Asia/Tokyo (UTC+9, no DST) of the week containing `now`. */
export function tokyoWeekStart(now: Date): Date {
  const shifted = new Date(now.getTime() + JST_MS);
  const sinceMonday = (shifted.getUTCDay() + 6) % 7;
  const mondayUtcMidnight = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() - sinceMonday);
  return new Date(mondayUtcMidnight - JST_MS);
}

// Compared at millisecond precision: the cursor carries a JS ISO string, but stored times may have microseconds.
const closedMs = sql`date_trunc('milliseconds', coalesce(${memos.doneAt}, ${memos.droppedAt}))`;
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

function encodeCursor(closedAt: string, id: string): string {
  return Buffer.from(`${closedAt}|${id}`).toString("base64url");
}

function decodeCursor(cursor: string): { closedAt: Date; id: string } {
  const [closed, id, ...rest] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const closedAt = new Date(closed ?? "");
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (rest.length > 0 || !id || !uuid.test(id) || Number.isNaN(closedAt.getTime()) || closedAt.toISOString() !== closed) {
    throw new InvalidCursorError();
  }
  return { closedAt, id };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function listHistory(
  db: Db,
  opts: { cursor: string | null; q: string | null; kind: HistoryKind; limit: number },
  now: Date,
): Promise<{ items: HistoryItem[]; nextCursor: string | null; stats?: WeekStats }> {
  const conds: (SQL | undefined)[] = [opts.kind === "all" ? ne(memos.status, "open") : eq(memos.status, opts.kind)];
  if (opts.cursor) {
    const c = decodeCursor(opts.cursor);
    conds.push(sql`(${closedMs}, ${memos.id}) < (${ts(c.closedAt)}, ${c.id}::uuid)`);
  }
  if (opts.q) {
    const pattern = `%${escapeLike(opts.q)}%`;
    conds.push(sql`(${memos.title} ilike ${pattern} or ${memos.rawText} ilike ${pattern})`);
  }
  const rows = await db
    .select()
    .from(memos)
    .where(and(...conds))
    .orderBy(desc(closedMs), desc(memos.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  const items: HistoryItem[] = page.map((m) => ({
    id: m.id,
    title: m.title,
    rawText: m.rawText,
    category: m.category,
    status: m.status === "dropped" ? "dropped" : "done",
    closedAt: (m.doneAt ?? m.droppedAt ?? m.createdAt).toISOString(),
    createdAt: m.createdAt.toISOString(),
  }));
  const last = items[items.length - 1];
  const nextCursor = rows.length > opts.limit && last ? encodeCursor(last.closedAt, last.id) : null;
  const withStats = !opts.cursor && !opts.q;
  return withStats ? { items, nextCursor, stats: await weekStats(db, now) } : { items, nextCursor };
}

export async function weekStats(db: Db, now: Date): Promise<WeekStats> {
  const start = tokyoWeekStart(now);
  const lastStart = new Date(start.getTime() - 7 * DAY_MS);
  const [counts] = await db
    .select({
      done: sql<number>`count(*) filter (where ${memos.status} = 'done' and ${memos.doneAt} >= ${ts(start)})::int`,
      dropped: sql<number>`count(*) filter (where ${memos.status} = 'dropped' and ${memos.droppedAt} >= ${ts(start)})::int`,
      lastWeekDone: sql<number>`count(*) filter (where ${memos.status} = 'done' and ${memos.doneAt} >= ${ts(lastStart)} and ${memos.doneAt} < ${ts(start)})::int`,
    })
    .from(memos);
  const doneThisWeek = await db
    .select({ category: memos.category, createdAt: memos.createdAt, doneAt: memos.doneAt })
    .from(memos)
    .where(sql`${memos.status} = 'done' and ${memos.doneAt} >= ${ts(start)}`);

  const byName = new Map<string, number>();
  for (const r of doneThisWeek) {
    const name = r.category?.trim() || OTHER;
    byName.set(name, (byName.get(name) ?? 0) + 1);
  }
  const rank = (name: string) => {
    const i = CATEGORY_ORDER.indexOf(name);
    return i === -1 ? CATEGORY_ORDER.length : i;
  };
  const byCategory = [...byName.entries()]
    .map(([name, done]) => ({ name, done }))
    .sort((a, b) => b.done - a.done || rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));

  let medianDaysToDone: number | null = null;
  if (doneThisWeek.length >= 3) {
    const days = doneThisWeek.map((r) => Math.max(0, ((r.doneAt?.getTime() ?? 0) - r.createdAt.getTime()) / DAY_MS)).sort((a, b) => a - b);
    const mid = days.length >> 1;
    const median = days.length % 2 ? days[mid] : (days[mid - 1] + days[mid]) / 2;
    medianDaysToDone = Math.round(median * 10) / 10;
  }
  return { weekStart: start.toISOString(), done: counts.done, dropped: counts.dropped, lastWeekDone: counts.lastWeekDone, byCategory, medianDaysToDone };
}
