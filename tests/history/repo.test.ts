import { beforeEach, describe, expect, test } from "vitest";
import { createTestDb, type Db } from "@/db/client";
import { events, memos, type MemoStatus } from "@/db/schema";
import { listHistory, tokyoWeekStart, weekStats } from "@/history/repo";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

// 2026-12-09 is a Wednesday. Tokyo Monday 2026-12-07 00:00 = 2026-12-06T15:00:00Z.
const NOW = new Date("2026-12-09T03:00:00Z");
let n = 0;
async function add(o: {
  status: MemoStatus;
  closed?: string;
  created?: string;
  title?: string;
  rawText?: string;
  category?: string | null;
}) {
  n++;
  const closed = o.closed ? new Date(o.closed) : null;
  const [row] = await db
    .insert(memos)
    .values({
      rawText: o.rawText ?? `raw${n}`,
      title: o.title ?? `t${n}`,
      category: o.category ?? null,
      status: o.status,
      sortKey: n,
      source: "web",
      createdAt: new Date(o.created ?? "2026-11-01T00:00:00Z"),
      doneAt: o.status === "done" ? closed : null,
      droppedAt: o.status === "dropped" ? closed : null,
    })
    .returning();
  return row;
}

describe("migration backfill", () => {
  test("dropped_at: 最新の dropped イベント、なければ created_at", async () => {
    // run the backfill statement against rows that lack dropped_at
    const a = await add({ status: "dropped", created: "2026-11-01T00:00:00Z" });
    const b = await add({ status: "dropped", created: "2026-11-02T00:00:00Z" });
    await db.insert(events).values([
      { kind: "dropped", memoId: a.id, createdAt: new Date("2026-11-05T00:00:00Z") },
      { kind: "dropped", memoId: a.id, createdAt: new Date("2026-11-09T00:00:00Z") },
      { kind: "reopened", memoId: a.id, createdAt: new Date("2026-11-20T00:00:00Z") },
    ]);
    const { readFileSync, readdirSync } = await import("node:fs");
    const file = readdirSync("drizzle").filter((f) => f.endsWith(".sql")).find((f) => readFileSync(`drizzle/${f}`, "utf8").includes("dropped_at"))!;
    const stmts = readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint");
    await db.execute(stmts.find((s) => s.trim().startsWith("UPDATE"))!);
    const rows = await db.select().from(memos);
    expect(rows.find((r) => r.id === a.id)?.droppedAt).toEqual(new Date("2026-11-09T00:00:00Z"));
    expect(rows.find((r) => r.id === b.id)?.droppedAt).toEqual(new Date("2026-11-02T00:00:00Z"));
  });
});

describe("listHistory", () => {
  const opts = { cursor: null, q: null, kind: "all" as const, limit: 50 };

  test("open は出ない。新しい順で、done/dropped が混ざる", async () => {
    await add({ status: "open" });
    const a = await add({ status: "done", closed: "2026-12-08T00:00:00Z" });
    const b = await add({ status: "dropped", closed: "2026-12-08T01:00:00Z" });
    const r = await listHistory(db, opts, NOW);
    expect(r.items.map((i) => i.id)).toEqual([b.id, a.id]);
    expect(r.items[0]).toMatchObject({ status: "dropped", closedAt: "2026-12-08T01:00:00.000Z" });
    expect(r.nextCursor).toBeNull();
  });

  test("keyset の2ページ目は重複も欠けもない（同時刻を含む）", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await add({ status: "done", closed: `2026-12-0${1 + Math.floor(i / 2)}T00:00:00Z` });
      ids.push(r.id);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const r = await listHistory(db, { ...opts, cursor, limit: 3 }, NOW);
      seen.push(...r.items.map((i) => i.id));
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen)).toEqual(new Set(ids));
  });

  test("不正な cursor は invalid", async () => {
    await expect(listHistory(db, { ...opts, cursor: "!!!" }, NOW)).rejects.toThrow("invalid");
    const bad = Buffer.from("notadate|abc").toString("base64url");
    await expect(listHistory(db, { ...opts, cursor: bad }, NOW)).rejects.toThrow("invalid");
  });

  test("q はタイトルと原文を大文字小文字無視で探し、% と _ はそのまま扱う", async () => {
    const a = await add({ status: "done", closed: "2026-12-08T00:00:00Z", title: "Buy Milk" });
    const b = await add({ status: "done", closed: "2026-12-08T01:00:00Z", title: "x", rawText: "ミルク買う" });
    await add({ status: "done", closed: "2026-12-08T02:00:00Z", title: "100%ok" });
    await add({ status: "done", closed: "2026-12-08T03:00:00Z", title: "a_b" });
    await add({ status: "done", closed: "2026-12-08T04:00:00Z", title: "axb" });
    expect((await listHistory(db, { ...opts, q: "milk" }, NOW)).items.map((i) => i.id)).toEqual([a.id]);
    expect((await listHistory(db, { ...opts, q: "ミルク" }, NOW)).items.map((i) => i.id)).toEqual([b.id]);
    expect((await listHistory(db, { ...opts, q: "%" }, NOW)).items.map((i) => i.title)).toEqual(["100%ok"]);
    expect((await listHistory(db, { ...opts, q: "a_b" }, NOW)).items.map((i) => i.title)).toEqual(["a_b"]);
  });

  test("kind で絞る", async () => {
    await add({ status: "done", closed: "2026-12-08T00:00:00Z" });
    const d = await add({ status: "dropped", closed: "2026-12-08T01:00:00Z" });
    const r = await listHistory(db, { ...opts, kind: "dropped" }, NOW);
    expect(r.items.map((i) => i.id)).toEqual([d.id]);
  });

  test("stats は cursor も q もないときだけ付く", async () => {
    await add({ status: "done", closed: "2026-12-08T00:00:00Z" });
    expect((await listHistory(db, opts, NOW)).stats).toBeDefined();
    expect((await listHistory(db, { ...opts, q: "t" }, NOW)).stats).toBeUndefined();
    const page = await listHistory(db, { ...opts, limit: 1 }, NOW);
    await add({ status: "done", closed: "2026-12-07T00:00:00Z" });
    const first = await listHistory(db, { ...opts, limit: 1 }, NOW);
    expect((await listHistory(db, { ...opts, cursor: first.nextCursor }, NOW)).stats).toBeUndefined();
    expect(page.items).toHaveLength(1);
  });
});

describe("tokyoWeekStart / weekStats", () => {
  test("月曜 0:00 Tokyo の境目", () => {
    expect(tokyoWeekStart(new Date("2026-12-06T14:59:00Z")).toISOString()).toBe("2026-11-29T15:00:00.000Z"); // Sun 23:59 JST
    expect(tokyoWeekStart(new Date("2026-12-06T15:00:00Z")).toISOString()).toBe("2026-12-06T15:00:00.000Z"); // Mon 00:00 JST
    expect(tokyoWeekStart(new Date("2026-12-09T03:00:00Z")).toISOString()).toBe("2026-12-06T15:00:00.000Z");
  });

  test("日曜23:59 は先週、月曜0:00 は今週。dropped は今週の dropped にだけ数える", async () => {
    await add({ status: "done", closed: "2026-12-06T14:59:00Z" }); // last week
    await add({ status: "done", closed: "2026-12-06T15:00:00Z" }); // this week
    await add({ status: "dropped", closed: "2026-12-06T14:59:00Z" }); // last week
    await add({ status: "dropped", closed: "2026-12-08T00:00:00Z" }); // this week
    const s = await weekStats(db, NOW);
    expect(s).toMatchObject({ weekStart: "2026-12-06T15:00:00.000Z", done: 1, dropped: 1, lastWeekDone: 1 });
  });

  test("先週の件数は先週の月曜〜今週の月曜の手前", async () => {
    await add({ status: "done", closed: "2026-11-29T15:00:00Z" });
    await add({ status: "done", closed: "2026-11-29T14:59:00Z" }); // two weeks ago
    expect((await weekStats(db, NOW)).lastWeekDone).toBe(1);
  });

  test("分類別は今週の done だけ。null は その他。件数順、同数は 仕事,家,趣味,その他", async () => {
    const c = "2026-12-08T00:00:00Z";
    await add({ status: "done", closed: c, category: "趣味" });
    await add({ status: "done", closed: c, category: "家" });
    await add({ status: "done", closed: c, category: "家" });
    await add({ status: "done", closed: c, category: null });
    await add({ status: "done", closed: c, category: "仕事" });
    await add({ status: "dropped", closed: c, category: "仕事" });
    await add({ status: "done", closed: "2026-12-01T00:00:00Z", category: "仕事" });
    expect((await weekStats(db, NOW)).byCategory).toEqual([
      { name: "家", done: 2 },
      { name: "仕事", done: 1 },
      { name: "趣味", done: 1 },
      { name: "その他", done: 1 },
    ]);
  });

  test("中央値は3件未満で null、あれば日数（小数1桁）", async () => {
    const c = (days: number) => new Date(new Date("2026-12-08T00:00:00Z").getTime() - days * 86400000).toISOString();
    await add({ status: "done", closed: "2026-12-08T00:00:00Z", created: c(1) });
    await add({ status: "done", closed: "2026-12-08T00:00:00Z", created: c(3) });
    expect((await weekStats(db, NOW)).medianDaysToDone).toBeNull();
    await add({ status: "done", closed: "2026-12-08T00:00:00Z", created: c(10.25) });
    expect((await weekStats(db, NOW)).medianDaysToDone).toBe(3);
    await add({ status: "done", closed: "2026-12-08T00:00:00Z", created: c(4.04) });
    expect((await weekStats(db, NOW)).medianDaysToDone).toBe(3.5); // median of 1,3,4.04,10.25 = 3.52
  });
});

