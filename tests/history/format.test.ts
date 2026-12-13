import { describe, expect, test } from "vitest";
import { byClosedDesc, dayLabel, daysBetween, statsWithout } from "@/history/format";
import type { HistoryItem, WeekStats } from "@/history/repo";

const labels = { today: "今日", yesterday: "昨日" };
const NOW = new Date("2026-12-09T03:00:00Z"); // Wed 12:00 Tokyo

describe("format", () => {
  test("日の見出し：今日・昨日・月日(曜)・別の年は年つき（Tokyo）", () => {
    expect(dayLabel("2026-12-09T00:00:00Z", NOW, labels)).toBe("今日");
    expect(dayLabel("2026-12-08T14:59:00Z", NOW, labels)).toBe("昨日"); // 23:59 Tokyo on the 8th
    expect(dayLabel("2026-12-08T15:00:00Z", NOW, labels)).toBe("今日"); // 00:00 Tokyo on the 9th
    expect(dayLabel("2026-12-02T03:00:00Z", NOW, labels)).toBe("12/2(水)");
    expect(dayLabel("2025-11-28T03:00:00Z", NOW, labels)).toBe("2025/11/28(金)");
  });
  test("メモから完了までの日数は Tokyo の暦日で数える", () => {
    expect(daysBetween("2026-12-06T14:59:00Z", "2026-12-06T15:01:00Z")).toBe(1);
    expect(daysBetween("2026-12-06T01:00:00Z", "2026-12-06T14:00:00Z")).toBe(0);
  });
  test("並びは終わった日時の新しい順、同時刻は id の大きい順", () => {
    const mk = (id: string, closedAt: string) => ({ id, closedAt }) as HistoryItem;
    const list = [mk("a", "2026-12-01T00:00:00.000Z"), mk("b", "2026-12-02T00:00:00.000Z"), mk("c", "2026-12-02T00:00:00.000Z")];
    expect(list.sort(byClosedDesc).map((i) => i.id)).toEqual(["c", "b", "a"]);
  });
  const stats: WeekStats = {
    weekStart: "2026-12-06T15:00:00.000Z",
    done: 3,
    dropped: 1,
    lastWeekDone: 2,
    byCategory: [{ name: "家", done: 3 }],
    medianDaysToDone: 2,
  };
  const item = (o: Partial<HistoryItem>) => ({ id: "x", category: "家", status: "done", closedAt: "2026-12-08T00:00:00.000Z", ...o }) as HistoryItem;
  test("戻したあとのまとめ：今週の完了・先週の完了・やらない", () => {
    expect(statsWithout(stats, item({}))).toMatchObject({ done: 2, byCategory: [{ name: "家", done: 2 }], medianDaysToDone: null });
    expect(statsWithout(stats, item({ closedAt: "2026-12-01T00:00:00.000Z" }))).toMatchObject({ done: 3, lastWeekDone: 1 });
    expect(statsWithout(stats, item({ status: "dropped" }))).toMatchObject({ dropped: 0, done: 3 });
    expect(statsWithout(stats, item({ closedAt: "2026-10-01T00:00:00.000Z" }))).toEqual(stats);
  });
});
