import { beforeEach, expect, test } from "vitest";
import { createTestDb, type Db } from "@/db/client";
import { createMemo, listOpenMemos, setPlace, setStatus } from "@/memos/repo";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

test("sortKey は作成順に増え、初回は 1000", async () => {
  const a = await createMemo(db, { text: "a", source: "web" });
  const b = await createMemo(db, { text: "b", source: "web" });
  expect(a.memo.sortKey).toBe(1000);
  expect(b.memo.sortKey).toBe(2000);
});

test("同じキーの再送は created:false で同じ行", async () => {
  const a = await createMemo(db, { text: "a", source: "shortcut", idempotencyKey: "k1" });
  const b = await createMemo(db, { text: "a", source: "shortcut", idempotencyKey: "k1" });
  expect(a.created).toBe(true);
  expect(b.created).toBe(false);
  expect(b.memo.id).toBe(a.memo.id);
  expect(await listOpenMemos(db)).toHaveLength(1);
});

test("setStatus: done で doneAt、open に戻すと null", async () => {
  const { memo } = await createMemo(db, { text: "a", source: "web" });
  const done = await setStatus(db, memo.id, "done");
  expect(done?.doneAt).not.toBeNull();
  const open = await setStatus(db, memo.id, "open");
  expect(open?.doneAt).toBeNull();
});

test("存在しない id は null", async () => {
  expect(await setStatus(db, "00000000-0000-4000-8000-000000000000", "done")).toBeNull();
  expect(await setPlace(db, "00000000-0000-4000-8000-000000000000", "家")).toBeNull();
});

test("sortKey が同じでも、作成の古い順 → id 順で安定して並ぶ", async () => {
  const { memos } = await import("@/db/schema");
  const at = (s: string) => new Date(s);
  await db.insert(memos).values([
    { id: "00000000-0000-4000-8000-00000000000b", rawText: "late", source: "web", sortKey: 1000, createdAt: at("2026-12-13T00:00:02Z") },
    { id: "00000000-0000-4000-8000-00000000000d", rawText: "tie-2", source: "web", sortKey: 1000, createdAt: at("2026-12-13T00:00:01Z") },
    { id: "00000000-0000-4000-8000-00000000000c", rawText: "tie-1", source: "web", sortKey: 1000, createdAt: at("2026-12-13T00:00:01Z") },
  ]);
  expect((await listOpenMemos(db)).map((m) => m.rawText)).toEqual(["tie-1", "tie-2", "late"]);
});
