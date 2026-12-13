import type { HistoryItem, WeekStats } from "./repo";

const DAY_MS = 86_400_000;
const OTHER = "その他";

const parts = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  weekday: "short",
});

function tokyo(d: Date) {
  const get = (t: string) => parts.formatToParts(d).find((p) => p.type === t)?.value ?? "";
  return { y: Number(get("year")), m: Number(get("month")), d: Number(get("day")), w: get("weekday") };
}

/** The Tokyo calendar day of an instant, as a sortable key. */
export function dayKey(iso: string | Date): string {
  const t = tokyo(new Date(iso));
  return `${t.y}-${String(t.m).padStart(2, "0")}-${String(t.d).padStart(2, "0")}`;
}

/** Whole Tokyo calendar days from `from` to `to` (never negative). */
export function daysBetween(from: string, to: string): number {
  const a = tokyo(new Date(from));
  const b = tokyo(new Date(to));
  return Math.max(0, Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / DAY_MS));
}

/** 「今日」「昨日」「12/10(水)」; another year gets 「2026/11/28(土)」. */
export function dayLabel(iso: string, now: Date, labels: { today: string; yesterday: string }): string {
  const key = dayKey(iso);
  if (key === dayKey(now)) return labels.today;
  if (key === dayKey(new Date(now.getTime() - DAY_MS))) return labels.yesterday;
  const t = tokyo(new Date(iso));
  const md = `${t.m}/${t.d}(${t.w})`;
  return t.y === tokyo(now).y ? md : `${t.y}/${md}`;
}

/** 「12/10 14:05」 in Tokyo. */
export function memoAtLabel(iso: string): string {
  const d = new Date(iso);
  const t = tokyo(d);
  const time = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  return `${t.m}/${t.d} ${time}`;
}

/** The week summary without `item` (shown the moment it is put back). The median cannot be redone here: dropped when it no longer has 3 to stand on. */
export function statsWithout(stats: WeekStats, item: HistoryItem): WeekStats {
  const closed = new Date(item.closedAt).getTime();
  const start = new Date(stats.weekStart).getTime();
  if (item.status === "dropped") {
    return closed >= start ? { ...stats, dropped: Math.max(0, stats.dropped - 1) } : stats;
  }
  if (closed >= start) {
    const name = item.category?.trim() || OTHER;
    const done = Math.max(0, stats.done - 1);
    return {
      ...stats,
      done,
      byCategory: stats.byCategory.map((c) => (c.name === name ? { ...c, done: c.done - 1 } : c)).filter((c) => c.done > 0),
      medianDaysToDone: done < 3 ? null : stats.medianDaysToDone,
    };
  }
  if (closed >= start - 7 * DAY_MS) return { ...stats, lastWeekDone: Math.max(0, stats.lastWeekDone - 1) };
  return stats;
}

/** Newest finished first; the same instant goes by id (the server's order). */
export function byClosedDesc(a: HistoryItem, b: HistoryItem): number {
  return a.closedAt < b.closedAt ? 1 : a.closedAt > b.closedAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
