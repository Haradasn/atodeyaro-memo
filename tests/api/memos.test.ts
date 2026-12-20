import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { organizeAfterCreate, retryStaleOrganize, setSchedulerForTests } from "@/ai/after-save";
import type { Organizer } from "@/ai/organize";
import { setOrganizerForTests } from "@/ai/run";
import { memos } from "@/db/schema";
import { createTestDb, getDb, setDbForTests } from "@/db/client";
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
  setSchedulerForTests(() => {}); // after() needs a request scope
});
afterEach(() => {
  setSchedulerForTests(undefined);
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

test("10001文字は 400、10000文字は 201", async () => {
  expect((await post({ text: "a".repeat(10001) })).status).toBe(400);
  expect((await post({ text: "a".repeat(10000) })).status).toBe(201);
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

const okOrganized = { title: "整理後", category: "その他", deadline: null, effortMinutes: 30, ambiguousTerms: [], clarifyQuestion: null };
type Row = { organizeStatus: string; organizeAttempts: number; title: string };
const row = async (id: string) => (await (await getDb()).select().from(memos).where(eq(memos.id, id)))[0] as Row;

describe("整理のつなぎ込み", () => {
  let scheduled: (() => Promise<void>)[];
  beforeEach(() => {
    scheduled = [];
    setSchedulerForTests((w) => void scheduled.push(w));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setSchedulerForTests(undefined);
    setOrganizerForTests(undefined);
  });
  const runScheduled = async () => {
    const w = scheduled.splice(0);
    for (const f of w) await f();
  };

  test("201 の後に整理が1回走る。同じキーの再送では走らない", async () => {
    const organizer = vi.fn<Organizer>(async () => okOrganized);
    setOrganizerForTests(organizer);
    const a = await post({ text: "x", idempotencyKey: "k" });
    const id = (await a.json()).memo.id as string;
    await post({ text: "x", idempotencyKey: "k" });
    expect(scheduled).toHaveLength(1);
    await runScheduled();
    expect(organizer).toHaveBeenCalledTimes(1);
    expect((await row(id)).organizeStatus).toBe("done");
  });

  test("保存の応答は整理の遅延（2秒）を待たない", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      setOrganizerForTests(() => new Promise((r) => setTimeout(() => r(okOrganized), 2000)));
      const t = Date.now();
      const res = await post({ text: "遅い" });
      expect(res.status).toBe(201);
      expect(Date.now() - t).toBeLessThan(500);
      const id = (await res.json()).memo.id as string;
      const p = runScheduled();
      await vi.advanceTimersByTimeAsync(2000);
      await p;
      expect((await row(id)).organizeStatus).toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });

  test("GET は整理を待たずに返し、失敗メモは3回で止まる", async () => {
    const organizer = vi.fn<Organizer>(async () => {
      throw new Error("boom");
    });
    setOrganizerForTests(organizer);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await create("失敗する");
    await runScheduled(); // attempt 1
    expect((await row(id)).organizeAttempts).toBe(1);
    for (let i = 0; i < 4; i++) {
      await list();
      expect(scheduled).toHaveLength(1);
      await runScheduled();
    }
    expect(organizer).toHaveBeenCalledTimes(3);
    expect(await row(id)).toMatchObject({ organizeStatus: "failed", organizeAttempts: 3 });
  });

  test("失敗後に直ると再試行で done になる", async () => {
    let fail = true;
    setOrganizerForTests(async () => {
      if (fail) throw new Error("boom");
      return okOrganized;
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await create("あとで直る");
    await runScheduled();
    fail = false;
    await list();
    await runScheduled();
    expect((await row(id)).organizeStatus).toBe("done");
  });

  test("pending は60秒たつまで再試行しない。古い順に最大5件", async () => {
    setOrganizerForTests(null);
    const db = await getDb();
    const base = new Date("2026-12-13T00:00:00Z");
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await create(`m${i}`));
    for (let i = 0; i < 7; i++) await db.update(memos).set({ createdAt: new Date(base.getTime() + i * 1000) }).where(eq(memos.id, ids[i]));
    const organizer = vi.fn<Organizer>(async () => okOrganized);
    setOrganizerForTests(organizer);
    await retryStaleOrganize(new Date(base.getTime() + 30_000));
    expect(organizer).not.toHaveBeenCalled();
    await retryStaleOrganize(new Date(base.getTime() + 120_000));
    expect(organizer).toHaveBeenCalledTimes(5);
    expect((await row(ids[4])).organizeStatus).toBe("done");
    expect((await row(ids[5])).organizeStatus).toBe("pending");
  });

  test("整理が使えないときは pending を skipped にするだけで failed は触らない", async () => {
    const db = await getDb();
    const a = await create("a");
    const b = await create("b");
    const old = new Date(Date.now() - 600_000);
    await db.update(memos).set({ createdAt: old }).where(eq(memos.id, a));
    await db.update(memos).set({ createdAt: old, organizeStatus: "failed", organizeAttempts: 1 }).where(eq(memos.id, b));
    setOrganizerForTests(null);
    await retryStaleOrganize();
    expect((await row(a)).organizeStatus).toBe("skipped");
    expect((await row(b)).organizeStatus).toBe("failed");
  });

  const hang = () => new Promise<never>(() => {});
  /** A run that gets killed mid-call: it claims (attempts +1) and never releases. */
  const killedRun = async (id: string, at: Date) => {
    const before = (await row(id)).organizeAttempts;
    void retryStaleOrganize(at);
    for (let i = 0; i < 200 && (await row(id)).organizeAttempts === before; i++) await new Promise((r) => setTimeout(r, 5));
  };

  test.each(["pending", "failed"] as const)("落とされた実行を繰り返しても %s は3回で止まる", async (status) => {
    const db = await getDb();
    const id = await create("落ちる");
    const t0 = new Date(Date.now() + 120_000);
    await db.update(memos).set({ createdAt: new Date(t0.getTime() - 600_000), organizeStatus: status }).where(eq(memos.id, id));
    const organizer = vi.fn<Organizer>(hang);
    setOrganizerForTests(organizer);
    for (let i = 0; i < 5; i++) await killedRun(id, new Date(t0.getTime() + i * 100_000));
    expect(organizer).toHaveBeenCalledTimes(3);
    expect((await row(id)).organizeAttempts).toBe(3);
  });

  test("API キーを後から入れると skipped のメモも整理される", async () => {
    const db = await getDb();
    const id = await create("後で整理");
    await db.update(memos).set({ organizeStatus: "skipped", organizeAttempts: 1 }).where(eq(memos.id, id));
    setOrganizerForTests(null);
    await retryStaleOrganize();
    expect((await row(id)).organizeStatus).toBe("skipped");
    setOrganizerForTests(async () => okOrganized);
    await retryStaleOrganize();
    expect((await row(id)).organizeStatus).toBe("done");
  });

  test("ORGANIZER=fake は決定的な整理を返す", async () => {
    vi.stubEnv("ORGANIZER", "fake");
    const id = await create("あいうえおかきくけこさしすせそたちつてとなにぬねの");
    await organizeAfterCreate(id);
    expect((await row(id)).title).toBe("あいうえおかきくけこさしすせそたちつてと（整理済み）");
  });

  test("同時の再試行でも整理は1回、落ちた実行（90秒超の貸し出し）は取り直せる", async () => {
    const db = await getDb();
    const id = await create("同時");
    const now = new Date(Date.now() + 120_000);
    const organizer = vi.fn<Organizer>(() => new Promise((r) => setTimeout(() => r(okOrganized), 100)));
    setOrganizerForTests(organizer);
    await Promise.all([retryStaleOrganize(now), retryStaleOrganize(now)]);
    expect(organizer).toHaveBeenCalledTimes(1);
    expect((await row(id)).organizeStatus).toBe("done");

    await db.update(memos).set({ organizeStatus: "pending", organizeStartedAt: new Date(now.getTime() - 91_000) }).where(eq(memos.id, id));
    await retryStaleOrganize(now);
    expect(organizer).toHaveBeenCalledTimes(2);
    await db.update(memos).set({ organizeStatus: "pending", organizeStartedAt: new Date(now.getTime() - 10_000) }).where(eq(memos.id, id));
    await retryStaleOrganize(now);
    expect(organizer).toHaveBeenCalledTimes(2);
  });
});

test("一覧の理由は読む時点で計算される（2日前のメモは『2日前から残ってる』）", async () => {
  const id = await create("古いメモ");
  await (await getDb())
    .update(memos)
    .set({ priorityReason: "今日メモした", organizeStatus: "done", createdAt: new Date(Date.now() - 2 * 86_400_000) })
    .where(eq(memos.id, id));
  const body = (await (await GET(req("GET"))).json()) as { memos: { id: string; priorityReason: string | null }[] };
  expect(body.memos.find((m) => m.id === id)?.priorityReason).toBe("2日前から残ってる");
});

test("整理に失敗・スキップしたメモにも理由が付く（pending だけ空）", async () => {
  const db = await getDb();
  const [f, k, p] = [await create("f"), await create("k"), await create("p")];
  await db.update(memos).set({ organizeStatus: "failed" }).where(eq(memos.id, f));
  await db.update(memos).set({ organizeStatus: "skipped" }).where(eq(memos.id, k));
  const body = (await (await GET(req("GET"))).json()) as { memos: { id: string; priorityReason: string | null }[] };
  const reason = (id: string) => body.memos.find((m) => m.id === id)?.priorityReason;
  expect(reason(f)).toBe("今日メモした");
  expect(reason(k)).toBe("今日メモした");
  expect(reason(p)).toBeNull();
});

test("PATCH: 返す理由は読み出し時に計算し直す（締め切りを付けたら変わる）", async () => {
  const id = await create("a");
  await (await getDb()).update(memos).set({ priorityReason: "今日メモした", organizeStatus: "done" }).where(eq(memos.id, id));
  const stale = await (await patch(id, { title: "題" })).json();
  expect(stale.memo.priorityReason).toBe("今日メモした");
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const { memo } = await (await patch(id, { deadline: soon })).json();
  expect(memo.priorityReason).toMatch(/^締め切りまで[23]日$/);
  const done = await (await patch(id, { status: "done" })).json();
  expect(done.memo.priorityReason).toMatch(/^締め切りまで/);
});

test("PATCH: pinned:false でピンだけ外れ、pinned:true は拒否される", async () => {
  const id = await create("a");
  await (await getDb()).update(memos).set({ pinnedUntil: new Date(Date.now() + 86_400_000), userEdited: [] }).where(eq(memos.id, id));
  expect((await patch(id, { pinned: true })).status).toBe(400);
  const { memo } = await (await patch(id, { pinned: false })).json();
  expect(memo.pinnedUntil).toBeNull();
  const [r] = await (await getDb()).select().from(memos).where(eq(memos.id, id));
  expect(r.userEdited).toEqual([]);
});
