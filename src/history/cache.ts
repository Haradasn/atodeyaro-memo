import type { HistoryItem, WeekStats } from "./repo";

const KEY = "atodeyaro:history:v1";

export type HistoryPage = { items: HistoryItem[]; nextCursor: string | null; stats: WeekStats };

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** The first page and week summary the server last gave us, or null if there is none or it cannot be trusted. */
export function readHistoryCache(storage: Storage | undefined = defaultStorage()): HistoryPage | null {
  try {
    const p = JSON.parse(storage?.getItem(KEY) ?? "null") as Partial<HistoryPage> | null;
    if (!p || !Array.isArray(p.items) || !p.stats || typeof p.stats.done !== "number") return null;
    return { items: p.items, nextCursor: p.nextCursor ?? null, stats: p.stats };
  } catch {
    return null;
  }
}

export function writeHistoryCache(page: HistoryPage, storage: Storage | undefined = defaultStorage()): void {
  try {
    storage?.setItem(KEY, JSON.stringify(page));
  } catch {
    // storage full or blocked: the cache is only a speed-up
  }
}

/** Forgets the device copy (used on logout). Never throws. */
export function clearHistoryCache(storage: Storage | undefined = defaultStorage()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // blocked storage: nothing more we can do
  }
}
