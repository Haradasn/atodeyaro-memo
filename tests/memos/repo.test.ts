import { beforeEach, describe, expect, test } from "vitest";
import { createTestDb, type Db } from "@/db/client";
import { asc, eq } from "drizzle-orm";
import { events, memos } from "@/db/schema";
import { createMemo, listOpenMemos, setPlace, setStatus, updateMemo } from "@/memos/repo";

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

test("新しい列の既定値", async () => {
  const { memo } = await createMemo(db, { text: "a", source: "web" });
  expect(memo.organizeStatus).toBe("pending");
  expect(memo.ambiguousTerms).toEqual([]);
  expect(memo.clarifyQuestion).toBeNull();
  expect(memo.category).toBeNull();
  expect(memo.deadline).toBeNull();
  expect(memo.effortMinutes).toBeNull();
  expect(memo.pinnedUntil).toBeNull();
  expect(memo.priorityReason).toBeNull();
});

test("updateMemo: 直した項目が userEdited に重複なく入り、edited イベントが残る", async () => {
  const { memo } = await createMemo(db, { text: "a", source: "web" });
  const a = await updateMemo(db, memo.id, { title: "新しい題", category: "仕事" });
  expect(a?.title).toBe("新しい題");
  expect(a?.category).toBe("仕事");
  await updateMemo(db, memo.id, { title: "もう一度" });
  const [row] = await db.select().from(memos).where(eq(memos.id, memo.id));
  expect([...row.userEdited].sort()).toEqual(["category", "title"]);
  const evs = await db.select().from(events).where(eq(events.memoId, memo.id));
  expect(evs.map((e) => e.kind)).toEqual(["edited", "edited"]);
  expect(evs[0].payload).toMatchObject({ fields: ["title", "category"], rankAtEvent: 0 });
});

test("updateMemo: 締め切り・作業量の変更でピンを外し、タイトル・分類ではピンを残す", async () => {
  const { memo } = await createMemo(db, { text: "a", source: "web" });
  const until = new Date(Date.now() + 86400000);
  await db.update(memos).set({ pinnedUntil: until }).where(eq(memos.id, memo.id));
  const t = await updateMemo(db, memo.id, { title: "x", category: "y" });
  expect(t?.pinnedUntil).toBe(until.toISOString());
  const d = await updateMemo(db, memo.id, { deadline: "2026-12-20T00:00:00+09:00" });
  expect(d?.pinnedUntil).toBeNull();
  expect(d?.deadline).toBe("2026-12-19T15:00:00.000Z");
  await db.update(memos).set({ pinnedUntil: until }).where(eq(memos.id, memo.id));
  const e = await updateMemo(db, memo.id, { effortMinutes: 30 });
  expect(e?.pinnedUntil).toBeNull();
  expect(e?.effortMinutes).toBe(30);
  const n = await updateMemo(db, memo.id, { deadline: null, effortMinutes: null });
  expect(n?.deadline).toBeNull();
  expect(n?.effortMinutes).toBeNull();
});

test("updateMemo: 存在しない id は null でイベントなし", async () => {
  expect(await updateMemo(db, "00000000-0000-4000-8000-000000000000", { title: "x" })).toBeNull();
  expect(await db.select().from(events)).toHaveLength(0);
});

test("setStatus: done で completed イベントが rankAtEvent 付きで1件", async () => {
  await createMemo(db, { text: "a", source: "web" });
  const b = await createMemo(db, { text: "b", source: "web" });
  await createMemo(db, { text: "c", source: "web" });
  await setStatus(db, b.memo.id, "done");
  const evs = await db.select().from(events);
  expect(evs).toHaveLength(1);
  expect(evs[0].kind).toBe("completed");
  expect(evs[0].memoId).toBe(b.memo.id);
  expect(evs[0].payload).toEqual({ rankAtEvent: 1 });
});

test("setStatus: dropped / reopened のイベント。open でなかったメモの rankAtEvent は null", async () => {
  const { memo } = await createMemo(db, { text: "a", source: "web" });
  await setStatus(db, memo.id, "dropped");
  await setStatus(db, memo.id, "open");
  const evs = await db.select().from(events).orderBy(asc(events.createdAt), asc(events.id));
  expect(evs.map((e) => e.kind).sort()).toEqual(["dropped", "reopened"]);
  const reopened = evs.find((e) => e.kind === "reopened");
  expect(reopened?.payload).toEqual({ rankAtEvent: null });
  expect(evs.find((e) => e.kind === "dropped")?.payload).toEqual({ rankAtEvent: 0 });
});

test("setStatus: 状態が変わらないときはイベントを増やさない", async () => {
  const { memo } = await createMemo(db, { text: "a", source: "web" });
  await setStatus(db, memo.id, "open");
  expect(await db.select().from(events)).toHaveLength(0);
});

describe("setStatus: doneAt / droppedAt / closedAt", () => {
  const now = new Date("2026-12-10T03:00:00Z");
  const get = async (id: string) => (await db.select().from(memos).where(eq(memos.id, id)))[0];

  test("done は doneAt=now・droppedAt=null、dropped は逆、open は両方 null", async () => {
    const { memo } = await createMemo(db, { text: "a", source: "web" });
    await setStatus(db, memo.id, "dropped", now);
    let row = await get(memo.id);
    expect([row.doneAt, row.droppedAt]).toEqual([null, now]);
    await setStatus(db, memo.id, "done", now);
    row = await get(memo.id);
    expect([row.doneAt, row.droppedAt]).toEqual([now, null]);
    await setStatus(db, memo.id, "open", now);
    row = await get(memo.id);
    expect([row.doneAt, row.droppedAt]).toEqual([null, null]);
  });

  test("closedAt が過去ならその時刻、未来なら now、open では無視", async () => {
    const { memo } = await createMemo(db, { text: "a", source: "web" });
    const past = new Date("2026-12-01T00:00:00Z");
    await setStatus(db, memo.id, "done", now, past);
    expect((await get(memo.id)).doneAt).toEqual(past);
    await setStatus(db, memo.id, "dropped", now, new Date("2027-01-01T00:00:00Z"));
    expect((await get(memo.id)).droppedAt).toEqual(now);
    await setStatus(db, memo.id, "open", now, past);
    const row = await get(memo.id);
    expect([row.doneAt, row.droppedAt]).toEqual([null, null]);
  });

  test("reopen は sortKey を変えず、期限切れのピンに触らない", async () => {
    const { memo } = await createMemo(db, { text: "a", source: "web" });
    const expired = new Date("2026-12-09T00:00:00Z");
    await db.update(memos).set({ pinnedUntil: expired }).where(eq(memos.id, memo.id));
    await setStatus(db, memo.id, "done", now);
    await setStatus(db, memo.id, "open", now);
    const row = await get(memo.id);
    expect(row.sortKey).toBe(memo.sortKey);
    expect(row.pinnedUntil).toEqual(expired);
  });
});
