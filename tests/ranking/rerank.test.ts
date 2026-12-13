import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db/client";
import { memos } from "@/db/schema";
import { rerankAll, rerankOrder, type Rankable } from "@/ranking/rank";

const now = new Date("2026-12-14T07:30:00+09:00");
const m = (id: string, o: Partial<Rankable> = {}): Rankable => ({
  id,
  deadline: null,
  effortMinutes: null,
  createdAt: new Date("2026-12-10T00:00:00Z"),
  pinnedUntil: null,
  sortKey: 0,
  ...o,
});

test("ピン留めは同じ位置のまま、残りは締め切り→古い順", () => {
  const list = [
    m("old", { createdAt: new Date("2026-12-01T00:00:00Z") }),
    m("pin", { pinnedUntil: new Date("2026-12-20T00:00:00Z") }),
    m("due", { deadline: new Date("2026-12-15T00:00:00Z") }),
  ];
  expect(rerankOrder(list, now).map((x) => x.id)).toEqual(["due", "pin", "old"]);
});

test("期限の切れたピンは並べ直しの対象", () => {
  const list = [m("a", { pinnedUntil: new Date("2026-12-01T00:00:00Z") }), m("b", { deadline: new Date("2026-12-15T00:00:00Z") })];
  expect(rerankOrder(list, now).map((x) => x.id)).toEqual(["b", "a"]);
});

test("rerankAll は開いたメモの並びキーを 1000 刻みに振り直す", async () => {
  const db = await createTestDb();
  await db.insert(memos).values([
    { rawText: "a", source: "web", sortKey: 5, createdAt: new Date("2026-12-01T00:00:00Z") },
    { rawText: "b", source: "web", sortKey: 7, deadline: new Date("2026-12-15T00:00:00Z") },
    { rawText: "c", source: "web", sortKey: 1, status: "done" },
  ]);
  await rerankAll(db, now);
  const open = await db.select().from(memos).where(eq(memos.status, "open")).orderBy(memos.sortKey);
  expect(open.map((x) => [x.rawText, x.sortKey])).toEqual([
    ["b", 1000],
    ["a", 2000],
  ]);
  const [done] = await db.select().from(memos).where(eq(memos.status, "done"));
  expect(done.sortKey).toBe(1);
});
