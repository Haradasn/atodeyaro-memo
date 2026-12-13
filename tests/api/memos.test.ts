import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestDb, setDbForTests } from "@/db/client";
import { GET, POST } from "@/app/api/memos/route";
import { PATCH } from "@/app/api/memos/[id]/route";
import { PATCH as PATCH_PLACE } from "@/app/api/memos/[id]/place/route";

const auth = { authorization: "Bearer tok-tok-tok-tok-tok-tok-tok-tok-tok-tok" };
const req = (method: string, body?: unknown, headers: Record<string, string> = auth) =>
  new Request("http://localhost/api/memos", {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
const post = (body: unknown, headers?: Record<string, string>) => POST(req("POST", body, headers));
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const patch = (id: string, body: unknown) => PATCH(req("PATCH", body), ctx(id));
const list = async () => ((await (await GET(req("GET"))).json()) as { memos: { id: string; doneAt: string | null }[] }).memos;
const create = async (text: string) => ((await (await post({ text })).json()) as { memo: { id: string } }).memo.id;

beforeEach(async () => {
  vi.stubEnv("API_TOKEN", "tok-tok-tok-tok-tok-tok-tok-tok-tok-tok");
  setDbForTests(await createTestDb());
});
afterEach(() => {
  setDbForTests(null);
  vi.unstubAllEnvs();
});

test("作成すると 201 と rawText が返る", async () => {
  const res = await post({ text: "例の資料まとめる" });
  expect(res.status).toBe(201);
  expect((await res.json()).memo.rawText).toBe("例の資料まとめる");
});

test("前後の空白は削られる", async () => {
  const res = await post({ text: " 電球 " });
  expect((await res.json()).memo.rawText).toBe("電球");
});

test("同じ idempotencyKey の再送は 200 で同じ id、件数は1", async () => {
  const a = await post({ text: "x", idempotencyKey: "k" });
  const b = await post({ text: "x", idempotencyKey: "k" });
  expect(a.status).toBe(201);
  expect(b.status).toBe(200);
  expect((await b.json()).memo.id).toBe((await a.json()).memo.id);
  expect(await list()).toHaveLength(1);
});

test("空白だけは 400", async () => {
  const res = await post({ text: "   " });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "invalid" });
});

test("4001文字は 400、4000文字は 201", async () => {
  expect((await post({ text: "a".repeat(4001) })).status).toBe(400);
  expect((await post({ text: "a".repeat(4000) })).status).toBe(201);
});

test("壊れた JSON は 400", async () => {
  expect((await post("{oops")).status).toBe(400);
});

test("トークンなしは 401 で本文は {error:'unauthorized'}", async () => {
  for (const res of [
    await post({ text: "x" }, {}),
    await GET(req("GET", undefined, {})),
    await PATCH(req("PATCH", { status: "done" }, {}), ctx("x")),
    await PATCH_PLACE(req("PATCH", { place: "家" }, {}), ctx("x")),
  ]) {
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  }
});

test("一覧は open のみ、sortKey 昇順（作成順）", async () => {
  const ids = [await create("1"), await create("2"), await create("3")];
  expect((await list()).map((m) => m.id)).toEqual(ids);
});

test("done にすると一覧から消え doneAt が入る。open に戻すと戻る", async () => {
  const id = await create("a");
  const res = await patch(id, { status: "done" });
  expect(res.status).toBe(200);
  expect((await res.json()).memo.doneAt).not.toBeNull();
  expect(await list()).toHaveLength(0);
  const back = await patch(id, { status: "open" });
  expect((await back.json()).memo.doneAt).toBeNull();
  expect(await list()).toHaveLength(1);
});

test("dropped にすると一覧から消える", async () => {
  const id = await create("a");
  expect((await patch(id, { status: "dropped" })).status).toBe(200);
  expect(await list()).toHaveLength(0);
});

test("存在しない id・UUID でない id の PATCH は 404", async () => {
  expect((await patch("00000000-0000-4000-8000-000000000000", { status: "done" })).status).toBe(404);
  expect((await patch("nope", { status: "done" })).status).toBe(404);
  expect((await PATCH_PLACE(req("PATCH", { place: "家" }), ctx("nope"))).status).toBe(404);
});

test("不正な status は 400", async () => {
  const id = await create("a");
  expect((await patch(id, { status: "weird" })).status).toBe(400);
});

test("place を付けられる", async () => {
  const id = await create("a");
  const res = await PATCH_PLACE(req("PATCH", { place: "ホームセンター" }), ctx(id));
  expect(res.status).toBe(200);
  expect((await res.json()).memo.place).toBe("ホームセンター");
  expect((await PATCH_PLACE(req("PATCH", { place: "" }), ctx(id))).status).toBe(400);
});

test("PATCH: 編集項目を受け付け、検証する", async () => {
  const id = await create("a");
  const res = await patch(id, { title: "題", category: "家", deadline: "2026-12-20T00:00:00+09:00", effortMinutes: 90 });
  expect(res.status).toBe(200);
  const { memo } = await res.json();
  expect(memo).toMatchObject({ title: "題", category: "家", effortMinutes: 90, deadline: "2026-12-19T15:00:00.000Z" });
  expect((await patch(id, { deadline: null, effortMinutes: null })).status).toBe(200);
  expect((await patch(id, { title: "あ".repeat(200) })).status).toBe(200);
  expect((await patch(id, { title: "あ".repeat(201) })).status).toBe(400);
  expect((await patch(id, { title: "" })).status).toBe(400);
  expect((await patch(id, { category: "あ".repeat(21) })).status).toBe(400);
  expect((await patch(id, { deadline: "いつか" })).status).toBe(400);
  expect((await patch(id, { effortMinutes: 0 })).status).toBe(400);
  expect((await patch(id, { effortMinutes: 10081 })).status).toBe(400);
  expect((await patch(id, { effortMinutes: 1.5 })).status).toBe(400);
  expect((await patch(id, {})).status).toBe(400);
});

test("PATCH: status と編集項目を一緒に送れる", async () => {
  const id = await create("a");
  const res = await patch(id, { status: "done", title: "題" });
  expect(res.status).toBe(200);
  const { memo } = await res.json();
  expect(memo).toMatchObject({ status: "done", title: "題" });
});
