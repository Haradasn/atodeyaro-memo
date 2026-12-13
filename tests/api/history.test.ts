import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { setSchedulerForTests } from "@/ai/after-save";
import { createTestDb, getDb, setDbForTests } from "@/db/client";
import { memos } from "@/db/schema";
import { GET } from "@/app/api/history/route";
import { PATCH } from "@/app/api/memos/[id]/route";
import { createMemo } from "@/memos/repo";

const auth = { authorization: "Bearer tok-tok-tok-tok-tok-tok-tok-tok-tok-tok" };
const get = (qs = "", headers: Record<string, string> = auth) => GET(new Request(`http://localhost/api/history${qs}`, { headers }));
const patch = (id: string, body: unknown) =>
  PATCH(new Request("http://localhost/api/memos/x", { method: "PATCH", headers: auth, body: JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  });

beforeEach(async () => {
  vi.stubEnv("API_TOKEN", "tok-tok-tok-tok-tok-tok-tok-tok-tok-tok");
  setDbForTests(await createTestDb());
  setSchedulerForTests(() => {});
});
afterEach(() => {
  setSchedulerForTests(undefined);
  setDbForTests(null);
  vi.unstubAllEnvs();
});

async function closed(n: number) {
  const db = await getDb();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const { memo } = await createMemo(db, { text: `m${i}`, source: "web" });
    await db.update(memos).set({ status: "done", doneAt: new Date(Date.now() - i * 60000) }).where(eq(memos.id, memo.id));
    ids.push(memo.id);
  }
  return ids;
}

test("未ログインは 401 {error:'unauthorized'}", async () => {
  const res = await get("", {});
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: "unauthorized" });
});

test("items・nextCursor・stats。2ページ目に stats は付かない", async () => {
  const ids = await closed(3);
  const res = await get("?limit=2");
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.items.map((i: { id: string }) => i.id)).toEqual(ids.slice(0, 2));
  expect(body.items[0]).toMatchObject({ title: null, rawText: "m0", status: "done" });
  expect(body.stats).toMatchObject({ done: 3 });
  const page2 = await (await get(`?limit=2&cursor=${encodeURIComponent(body.nextCursor)}`)).json();
  expect(page2.items.map((i: { id: string }) => i.id)).toEqual(ids.slice(2));
  expect(page2.nextCursor).toBeNull();
  expect(page2.stats).toBeUndefined();
});

test.each([
  ["?cursor=%21%21"],
  ["?kind=bogus"],
  ["?limit=0"],
  ["?limit=abc"],
  ["?limit=101"],
  ["?q="],
  [`?q=${"a".repeat(101)}`],
])("不正な入力 %s は 400 invalid", async (qs) => {
  const res = await get(qs);
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "invalid" });
});

test("q は前後の空白を削って絞る", async () => {
  await closed(2);
  const body = await (await get("?q=%20m1%20")).json();
  expect(body.items).toHaveLength(1);
  expect(body.stats).toBeUndefined();
});

test("PATCH closedAt: 過去ならその時刻、未来は無視して now", async () => {
  const db = await getDb();
  const { memo } = await createMemo(db, { text: "a", source: "web" });
  const past = "2026-01-01T00:00:00.000Z";
  const r1 = await patch(memo.id, { status: "done", closedAt: past });
  expect((await r1.json()).memo.doneAt).toBe(past);
  const before = Date.now();
  const r2 = await patch(memo.id, { status: "dropped", closedAt: "2999-01-01T00:00:00.000Z" });
  expect(r2.status).toBe(200);
  const [row] = await db.select().from(memos).where(eq(memos.id, memo.id));
  expect(row.droppedAt!.getTime()).toBeGreaterThanOrEqual(before);
  expect(row.doneAt).toBeNull();
});

test("PATCH closedAt だけ・不正な形式は 400", async () => {
  const db = await getDb();
  const { memo } = await createMemo(db, { text: "a", source: "web" });
  expect((await patch(memo.id, { closedAt: "2026-01-01T00:00:00.000Z" })).status).toBe(400);
  expect((await patch(memo.id, { status: "done", closedAt: "yesterday" })).status).toBe(400);
});
