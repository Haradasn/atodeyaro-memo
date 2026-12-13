import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setSchedulerForTests } from "@/ai/after-save";
import { createTestDb, setDbForTests } from "@/db/client";
import { POST as createPost } from "@/app/api/memos/route";
import { POST } from "@/app/api/memos/[id]/move/route";

const auth = { authorization: "Bearer tok-tok-tok-tok-tok-tok-tok-tok-tok-tok" };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const move = (id: string, body: unknown, headers: Record<string, string> = auth) =>
  POST(new Request("http://localhost/x", { method: "POST", headers, body: JSON.stringify(body) }), ctx(id));
const create = async (text: string) =>
  ((await (await createPost(new Request("http://localhost/api/memos", { method: "POST", headers: auth, body: JSON.stringify({ text }) }))).json()) as { memo: { id: string } }).memo.id;

beforeEach(async () => {
  vi.stubEnv("API_TOKEN", "tok-tok-tok-tok-tok-tok-tok-tok-tok-tok");
  setDbForTests(await createTestDb());
  setSchedulerForTests(() => {}); // after() needs a request scope
});
afterEach(() => {
  setSchedulerForTests(undefined);
  setDbForTests(null);
  vi.unstubAllEnvs();
});

test("200 で pinnedUntil 付きの memo、並びが入れ替わる", async () => {
  await create("a");
  const b = await create("b");
  const res = await move(b, { dir: "up" });
  expect(res.status).toBe(200);
  const { memo } = await res.json();
  expect(memo.pinnedUntil).not.toBeNull();
  expect(memo.sortKey).toBeLessThan(1000);
});

test("認証なしは 401 {error:'unauthorized'}", async () => {
  const res = await move("00000000-0000-4000-8000-000000000000", { dir: "up" }, {});
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: "unauthorized" });
});

test("存在しない id と UUID でない id は 404、dir 不正は 400", async () => {
  expect((await move("00000000-0000-4000-8000-000000000000", { dir: "up" })).status).toBe(404);
  expect((await move("nope", { dir: "up" })).status).toBe(404);
  const a = await create("a");
  expect((await move(a, { dir: "left" })).status).toBe(400);
});
