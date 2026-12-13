import { describe, expect, test } from "vitest";
import { clearHistoryCache, readHistoryCache, writeHistoryCache } from "@/history/cache";
import type { HistoryItem, WeekStats } from "@/history/repo";

const item = (id: string): HistoryItem => ({
  id,
  title: id,
  rawText: id,
  category: "家",
  status: "done",
  closedAt: "2026-12-10T03:00:00.000Z",
  createdAt: "2026-12-08T03:00:00.000Z",
});
const stats: WeekStats = {
  weekStart: "2026-12-06T15:00:00.000Z",
  done: 1,
  dropped: 0,
  lastWeekDone: 0,
  byCategory: [{ name: "家", done: 1 }],
  medianDaysToDone: null,
};

function fakeStorage(data: Record<string, string> = {}): Storage {
  return {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v),
    removeItem: (k: string) => void delete data[k],
  } as unknown as Storage;
}

const broken = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
} as unknown as Storage;

describe("history cache", () => {
  test("書いた最初のページとまとめをそのまま読める（キーは atodeyaro:history:v1）", () => {
    const data: Record<string, string> = {};
    const s = fakeStorage(data);
    writeHistoryCache({ items: [item("a")], nextCursor: "c", stats }, s);
    expect(Object.keys(data)).toEqual(["atodeyaro:history:v1"]);
    expect(readHistoryCache(s)).toEqual({ items: [item("a")], nextCursor: "c", stats });
  });
  test("何もない・壊れている・形が違うときは null", () => {
    expect(readHistoryCache(fakeStorage())).toBeNull();
    expect(readHistoryCache(fakeStorage({ "atodeyaro:history:v1": "{oops" }))).toBeNull();
    expect(readHistoryCache(fakeStorage({ "atodeyaro:history:v1": JSON.stringify({ items: "x" }) }))).toBeNull();
  });
  test("ストレージが使えなくても投げない", () => {
    expect(() => writeHistoryCache({ items: [], nextCursor: null, stats }, broken)).not.toThrow();
    expect(readHistoryCache(broken)).toBeNull();
    expect(() => clearHistoryCache(broken)).not.toThrow();
  });
  test("clear で消える", () => {
    const s = fakeStorage();
    writeHistoryCache({ items: [], nextCursor: null, stats }, s);
    clearHistoryCache(s);
    expect(readHistoryCache(s)).toBeNull();
  });
});
