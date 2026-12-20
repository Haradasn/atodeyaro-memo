import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { retryStaleOrganize, setSchedulerForTests } from "@/ai/after-save";
import type { Organizer } from "@/ai/organize";
import { setOrganizerForTests } from "@/ai/run";
import { memos } from "@/db/schema";
import { createTestDb, getDb, setDbForTests } from "@/db/client";
import { GET as LIST, POST as CREATE } from "@/app/api/memos/route";
import { GET, PATCH } from "@/app/api/memos/[id]/route";
import { POST as ADD_NOTE } from "@/app/api/memos/[id]/notes/route";
import { POST as ORGANIZE } from "@/app/api/memos/[id]/organize/route";

const auth = { authorization: "Bearer tok-tok-tok-tok-tok-tok-tok-tok-tok-tok" };
const req = (method: string, body?: unknown, headers: Record<string, string> = auth) =>
  new Request("http://localhost/api/memos", { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const create = async (text = "資料まとめる") => ((await (await CREATE(req("POST", { text }))).json()) as { memo: { id: string } }).memo.id;
const note = (id: string, body: unknown, headers?: Record<string, string>) => ADD_NOTE(req("POST", body, headers), ctx(id));
const row = async (id: string) => (await (await getDb()).select().from(memos).where(eq(memos.id, id)))[0];
const scheduled: (() => Promise<void>)[] = [];

beforeEach(async () => {
  vi.stubEnv("API_TOKEN", "tok-tok-tok-tok-tok-tok-tok-tok-tok-tok");
  setDbForTests(await createTestDb());
  scheduled.length = 0;
  setSchedulerForTests((w) => void scheduled.push(w));
  setOrganizerForTests(null);
});
afterEach(() => {
  setSchedulerForTests(undefined);
  setOrganizerForTests(undefined);
  setDbForTests(null);
  vi.unstubAllEnvs();
});

const settle = async (id: string) => {
  const db = await getDb();
  await db.update(memos).set({ organizeStatus: "done", organizedAt: new Date("2026-01-01T00:00:00Z"), organizeAttempts: 1, organizeStartedAt: null }).where(eq(memos.id, id));
};

test("付け足すと 201 で {memo, notes}、整理は pending にならず再整理が予約される", async () => {
  const id = await create();
  await settle(id);
  scheduled.length = 0;
  const res = await note(id, { text: " 金曜じゃなくて月曜 ", idempotencyKey: "n1" });
  expect(res.status).toBe(201);
  const body = await res.json();
  expect(body.notes).toHaveLength(1);
  expect(body.notes[0]).toMatchObject({ text: "金曜じゃなくて月曜" });
  expect(body.memo).toMatchObject({ noteCount: 1, reorganizing: true, reorganizeFailed: false, organizeStatus: "done", userEdited: [] });
  expect(scheduled).toHaveLength(1);
  const r = await row(id);
  expect(r.organizeStatus).toBe("done");
  expect(r.organizeAttempts).toBe(0);
  expect(r.organizeRequestedAt).not.toBeNull();
  expect(r.rawText).toBe("資料まとめる");
});

test("同じキーの再送は 200 で今の状態を返し、二重に挿入も再整理もしない", async () => {
  const id = await create();
  await settle(id);
  await note(id, { text: "a", idempotencyKey: "same" });
  const after1 = await row(id);
  await (await getDb()).update(memos).set({ organizeAttempts: 2 }).where(eq(memos.id, id));
  scheduled.length = 0;
  const again = await note(id, { text: "a", idempotencyKey: "same" });
  expect(again.status).toBe(200);
  expect((await again.json()).notes).toHaveLength(1);
  expect(scheduled).toHaveLength(0);
  const r = await row(id);
  expect(r.organizeAttempts).toBe(2);
  expect(r.organizeRequestedAt?.getTime()).toBe(after1.organizeRequestedAt?.getTime());
});

test("検証：空白・10001字・キー無し・長すぎるキーは 400、401、404", async () => {
  const id = await create();
  expect((await note(id, { text: "   ", idempotencyKey: "k" })).status).toBe(400);
  expect((await note(id, { text: "あ".repeat(10001), idempotencyKey: "k" })).status).toBe(400);
  expect((await note(id, { text: "あ".repeat(10000), idempotencyKey: "k10000" })).status).toBe(201);
  expect((await note(id, { text: "x" })).status).toBe(400);
  expect((await note(id, { text: "x", idempotencyKey: "k".repeat(101) })).status).toBe(400);
  const un = await note(id, { text: "x", idempotencyKey: "k" }, {});
  expect(un.status).toBe(401);
  expect(await un.json()).toEqual({ error: "unauthorized" });
  expect((await note("not-a-uuid", { text: "x", idempotencyKey: "k" })).status).toBe(404);
  expect((await note("00000000-0000-4000-8000-000000000000", { text: "x", idempotencyKey: "k9" })).status).toBe(404);
});

test("GET /api/memos/:id は {memo, notes}（古い順）、一覧は本文を返さず noteCount だけ", async () => {
  const id = await create();
  await note(id, { text: "一つめ", idempotencyKey: "a" });
  await note(id, { text: "二つめ", idempotencyKey: "b" });
  const res = await GET(req("GET"), ctx(id));
  const body = await res.json();
  expect(body.notes.map((n: { text: string }) => n.text)).toEqual(["一つめ", "二つめ"]);
  expect(body.memo.noteCount).toBe(2);
  const list = (await (await LIST(req("GET"))).json()).memos;
  expect(list[0].noteCount).toBe(2);
  expect(list[0].notes).toBeUndefined();
  expect((await GET(req("GET"), ctx("nope"))).status).toBe(404);
  expect((await GET(req("GET", undefined, {}), ctx(id))).status).toBe(401);
});

test("organize は attempts を0に戻して再整理を予約する（状態は pending にしない）", async () => {
  const id = await create();
  await (await getDb()).update(memos).set({ organizeStatus: "done", organizedAt: new Date("2026-01-01T00:00:00Z"), organizeAttempts: 3 }).where(eq(memos.id, id));
  scheduled.length = 0;
  const res = await ORGANIZE(req("POST"), ctx(id));
  expect(res.status).toBe(200);
  expect((await res.json()).memo).toMatchObject({ reorganizing: true, reorganizeFailed: false });
  expect(scheduled).toHaveLength(1);
  const r = await row(id);
  expect(r).toMatchObject({ organizeAttempts: 0, organizeStatus: "done" });
  expect((await ORGANIZE(req("POST", undefined, {}), ctx(id))).status).toBe(401);
  expect((await ORGANIZE(req("POST"), ctx("x"))).status).toBe(404);
});

test("reorganizeFailed は reorganizing かつ attempts >= 3", async () => {
  const id = await create();
  await settle(id);
  await note(id, { text: "x", idempotencyKey: "a" });
  await (await getDb()).update(memos).set({ organizeAttempts: 3 }).where(eq(memos.id, id));
  const { memo } = await (await GET(req("GET"), ctx(id))).json();
  expect(memo).toMatchObject({ reorganizing: true, reorganizeFailed: true, organizeStatus: "done" });
});

test("PATCH release は userEdited から外し、再整理を予約する", async () => {
  const id = await create();
  await settle(id);
  await PATCH(req("PATCH", { title: "自分で決めた", deadline: "2026-12-20T14:59:00Z" }), ctx(id));
  expect((await row(id)).userEdited.sort()).toEqual(["deadline", "title"]);
  scheduled.length = 0;
  const res = await PATCH(req("PATCH", { release: ["deadline"] }), ctx(id));
  expect(res.status).toBe(200);
  const { memo } = await res.json();
  expect(memo.userEdited).toEqual(["title"]);
  expect(memo.reorganizing).toBe(true);
  expect(scheduled).toHaveLength(1);
  const r = await row(id);
  expect(r).toMatchObject({ title: "自分で決めた", organizeAttempts: 0, organizeStatus: "done" });
  expect((await PATCH(req("PATCH", { release: ["bogus"] }), ctx(id))).status).toBe(400);
  expect((await PATCH(req("PATCH", { release: [] }), ctx(id))).status).toBe(400);
});

test("list-time retry は要整理（付け足しあり）の memo を拾う。使い切り・lease中は拾わない", async () => {
  const ran: string[] = [];
  const org: Organizer = async (i) => {
    ran.push(i.rawText);
    return { title: "t", category: "その他", deadline: null, effortMinutes: null, ambiguousTerms: [], clarifyQuestion: null };
  };
  setOrganizerForTests(org);
  const a = await create("a");
  const b = await create("b");
  const c = await create("c");
  const db = await getDb();
  for (const id of [a, b, c]) {
    await settle(id);
    await note(id, { text: "n", idempotencyKey: `k-${id}` });
  }
  await db.update(memos).set({ organizeAttempts: 3 }).where(eq(memos.id, b));
  await db.update(memos).set({ organizeStartedAt: new Date() }).where(eq(memos.id, c));
  await retryStaleOrganize(new Date());
  expect(ran).toEqual(["a"]);
  const r = await row(a);
  expect(r.organizedAt!.getTime()).toBe(r.organizeRequestedAt!.getTime());
  ran.length = 0;
  await retryStaleOrganize(new Date());
  expect(ran).toEqual([]);
});

test("再送で再アームを直す：挿入後に再アームが失敗した状態からの再送で付け足しが拾われる", async () => {
  const id = await create();
  await settle(id);
  await note(id, { text: "a", idempotencyKey: "lost" });
  await (await getDb()).update(memos).set({ organizeRequestedAt: null, organizeAttempts: 2 }).where(eq(memos.id, id)); // re-arm never happened
  scheduled.length = 0;
  const again = await note(id, { text: "a", idempotencyKey: "lost" });
  expect(again.status).toBe(200);
  expect((await again.json()).memo).toMatchObject({ reorganizing: true, noteCount: 1 });
  expect(scheduled).toHaveLength(1);
  expect((await row(id)).organizeAttempts).toBe(0);
});

test("organize_requested_at は後ろへ戻らない", async () => {
  const id = await create();
  const future = new Date(Date.now() + 3600_000);
  await (await getDb()).update(memos).set({ organizeRequestedAt: future }).where(eq(memos.id, id));
  await ORGANIZE(req("POST"), ctx(id));
  expect((await row(id)).organizeRequestedAt!.getTime()).toBe(future.getTime());
});

test("一覧の GET は maxDuration 60、AIなしでも付け足しで reorganizing が残り続けない", async () => {
  expect((await import("@/app/api/memos/route")).maxDuration).toBe(60);
  const id = await create();
  await settle(id);
  await note(id, { text: "x", idempotencyKey: "z" });
  await retryStaleOrganize(new Date()); // organizer is null here
  const { memo } = await (await GET(req("GET"), ctx(id))).json();
  expect(memo.reorganizing).toBe(false);
});

test("手放した項目は次の整理で AI の値に上書きされる", async () => {
  setOrganizerForTests(async () => ({ title: "AIの題", category: "仕事", deadline: null, effortMinutes: null, ambiguousTerms: [], clarifyQuestion: null }));
  const id = await create();
  await settle(id);
  await PATCH(req("PATCH", { title: "自分の題" }), ctx(id));
  await retryStaleOrganize(new Date());
  expect((await row(id)).title).toBe("自分の題");
  await PATCH(req("PATCH", { release: ["title"] }), ctx(id));
  await scheduled.at(-1)!();
  expect((await row(id)).title).toBe("AIの題");
});

test("別のメモで使ったキーの再送は 409 で、何も挿入しない", async () => {
  const a = await create("一つめ");
  const b = await create("二つめ");
  expect((await note(a, { text: "足す", idempotencyKey: "same-key" })).status).toBe(201);
  const r = await note(b, { text: "足す", idempotencyKey: "same-key" });
  expect(r.status).toBe(409);
  expect((await row(b)).organizeRequestedAt).toBeNull();
});
