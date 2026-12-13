import { beforeEach, expect, test } from "vitest";
import { asc, eq } from "drizzle-orm";
import { createTestDb, type Db } from "@/db/client";
import { events, memos } from "@/db/schema";
import { createMemo, listOpenMemos } from "@/memos/repo";
import { compareBase, isPinned, placeInList, moveMemo, reasonFor, type Rankable } from "@/ranking/rank";

const now = new Date("2026-12-13T03:00:00Z"); // 12:00 Tokyo
const tokyo = (d: string, hm = "23:59") => new Date(`${d}T${hm}:00+09:00`);
const r = (id: string, o: Partial<Rankable> = {}): Rankable => ({
  id,
  deadline: null,
  effortMinutes: null,
  createdAt: tokyo("2026-12-10", "10:00"),
  pinnedUntil: null,
  sortKey: 1000,
  ...o,
});

test("締め切りの近い順（期限切れが先頭）、締め切りなしは後ろで古い順", () => {
  const list = [
    r("none-new", { createdAt: tokyo("2026-12-12", "09:00") }),
    r("far", { deadline: tokyo("2026-12-20") }),
    r("none-old", { createdAt: tokyo("2026-12-01", "09:00") }),
    r("over", { deadline: tokyo("2026-12-11") }),
    r("near", { deadline: tokyo("2026-12-14") }),
  ];
  expect(list.sort((a, b) => compareBase(a, b, now)).map((m) => m.id)).toEqual(["over", "near", "far", "none-old", "none-new"]);
});

test("reasonFor: 締め切りまで・今日・過ぎてる", () => {
  expect(reasonFor(r("a", { deadline: tokyo("2026-12-15"), effortMinutes: 180 }), now)).toBe("締め切りまで2日・作業3時間");
  expect(reasonFor(r("a", { deadline: tokyo("2026-12-13") }), now)).toBe("今日が締め切り");
  expect(reasonFor(r("a", { deadline: tokyo("2026-12-11") }), now)).toBe("締め切りを2日過ぎてる");
});

test("reasonFor: 作業量なしは作業の部分を省く、メモ日数", () => {
  expect(reasonFor(r("a", { createdAt: tokyo("2026-12-10", "10:00") }), now)).toBe("3日前から残ってる");
  expect(reasonFor(r("a", { createdAt: tokyo("2026-12-13", "00:30") }), now)).toBe("今日メモした");
});

test("reasonFor: 23.75時間以上は丸めて24時間にならず日表記", () => {
  const e = (n: number) => reasonFor(r("a", { effortMinutes: n, createdAt: now }), now);
  expect(e(1439)).toBe("今日メモした・作業1日");
  expect(e(1410)).toBe("今日メモした・作業23.5時間");
});

test("reasonFor: 作業量の単位と丸め", () => {
  const e = (n: number) => reasonFor(r("a", { effortMinutes: n, createdAt: now }), now);
  expect(e(30)).toBe("今日メモした・作業30分");
  expect(e(90)).toBe("今日メモした・作業1.5時間");
  expect(e(120)).toBe("今日メモした・作業2時間");
  expect(e(1440 * 2)).toBe("今日メモした・作業2日");
});

test("Tokyo の日付境界: UTC では同日でも Tokyo では別の日", () => {
  const lateNow = new Date("2026-12-13T14:30:00Z"); // 23:30 Tokyo 12/13
  expect(reasonFor(r("a", { createdAt: new Date("2026-12-13T15:30:00Z") }), lateNow)).toBe("今日メモした"); // 00:30 Tokyo 12/14 は未来側
  expect(reasonFor(r("a", { createdAt: new Date("2026-12-12T15:30:00Z") }), lateNow)).toBe("今日メモした"); // 00:30 Tokyo 12/13
  expect(reasonFor(r("a", { createdAt: new Date("2026-12-12T14:30:00Z") }), lateNow)).toBe("1日前から残ってる"); // 23:30 Tokyo 12/12
  expect(reasonFor(r("a", { deadline: tokyo("2026-12-13") }), lateNow)).toBe("今日が締め切り");
});

test("isPinned: 7日後（期限切れ）は false", () => {
  const m = r("a", { pinnedUntil: new Date(now.getTime() + 7 * 86_400_000) });
  expect(isPinned(m, now)).toBe(true);
  expect(isPinned(m, new Date(now.getTime() + 8 * 86_400_000))).toBe(false);
  expect(isPinned(r("b"), now)).toBe(false);
});

test("placeInList: ピンは動かさず、unpinned の位置に隣の間の key を返す", () => {
  const pin = new Date(now.getTime() + 86_400_000);
  const list = [
    r("a", { deadline: tokyo("2026-12-14"), sortKey: 1000 }),
    r("p", { deadline: tokyo("2026-12-30"), sortKey: 2000, pinnedUntil: pin }),
    r("b", { deadline: tokyo("2026-12-20"), sortKey: 3000 }),
  ];
  // 12-16 は a の後、b の前。b の直前（実際の隣）は p なので 2000..3000 の間
  const k = placeInList(list, r("new", { deadline: tokyo("2026-12-16") }), now).key;
  expect(k).toBeGreaterThan(2000);
  expect(k).toBeLessThan(3000);
  // 先頭に入る
  expect(placeInList(list, r("new", { deadline: tokyo("2026-12-12") }), now).key).toBeLessThan(1000);
  // 最後（締め切りなし）は末尾
  expect(placeInList(list, r("new"), now).key).toBeGreaterThan(3000);
});

test("placeInList: 隣のキーが同じ場合は隣以降をずらして間に入る", () => {
  const list = [r("a", { deadline: tokyo("2026-12-14"), sortKey: 1000 }), r("b", { deadline: tokyo("2026-12-20"), sortKey: 1000 })];
  const { key, shiftIds } = placeInList(list, r("new", { deadline: tokyo("2026-12-16") }), now);
  expect(shiftIds).toEqual(["b"]);
  expect(key).toBeGreaterThan(1000);
  expect(key).toBeLessThan(1000 + 2000);
});

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});
const mk = async (t: string) => (await createMemo(db, { text: t, source: "web" })).memo.id;
const order = async () => (await listOpenMemos(db)).map((m) => m.rawText);

test("moveMemo: 上げる/下げる、7日ピン、rank_adjusted イベント", async () => {
  await mk("a");
  await mk("b");
  const c = await mk("c");
  const moved = await moveMemo(db, c, "up", now);
  expect(await order()).toEqual(["a", "c", "b"]);
  expect(new Date(moved!.pinnedUntil!).getTime()).toBe(now.getTime() + 7 * 86_400_000);
  const ev = await db.select().from(events).where(eq(events.memoId, c)).orderBy(asc(events.createdAt));
  expect(ev.map((e) => [e.kind, e.payload])).toEqual([["rank_adjusted", { from: 2, to: 1 }]]);
  await moveMemo(db, c, "down", now);
  expect(await order()).toEqual(["a", "b", "c"]);
});

test("moveMemo: 先頭を上げる・末尾を下げるは何もしない（イベントなし）", async () => {
  const a = await mk("a");
  const b = await mk("b");
  const top = await moveMemo(db, a, "up", now);
  const bottom = await moveMemo(db, b, "down", now);
  expect(top!.pinnedUntil).toBeNull();
  expect(bottom!.pinnedUntil).toBeNull();
  expect(await db.select().from(events)).toHaveLength(0);
  expect(await order()).toEqual(["a", "b"]);
});

test("moveMemo: 先頭へ・末尾へも動く／存在しない id は null", async () => {
  const a = await mk("a");
  const b = await mk("b");
  await moveMemo(db, b, "up", now);
  expect(await order()).toEqual(["b", "a"]);
  await moveMemo(db, b, "down", now);
  await moveMemo(db, a, "down", now);
  expect(await order()).toEqual(["b", "a"]);
  expect(await moveMemo(db, "00000000-0000-4000-8000-000000000000", "up", now)).toBeNull();
  expect((await db.select().from(memos).where(eq(memos.id, a)))[0].pinnedUntil).not.toBeNull();
});
