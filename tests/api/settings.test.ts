import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestDb, setDbForTests, type Db } from "@/db/client";
import { clarifications, events, memoNotes, memos, notifications, passkeys, pushSubscriptions, settings } from "@/db/schema";
import { passkeyEpochTag, signSession, SESSION_COOKIE } from "@/lib/auth";
import { GET, PATCH } from "@/app/api/settings/route";
import { GET as EXPORT } from "@/app/api/export/route";
import { POST as PUSH_STATUS } from "@/app/api/push/status/route";
import { DELETE as DELETE_PASSKEY } from "@/app/api/passkeys/[id]/route";

let db: Db;
const TOKEN = "t".repeat(40);
const cookie = () => `${SESSION_COOKIE}=${signSession(new Date())}`;
const bearer = { authorization: `Bearer ${TOKEN}` };
const req = (method: string, body?: unknown, headers: Record<string, string> = { cookie: cookie() }) =>
  new Request("http://localhost/api/x", { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", "s".repeat(40));
  vi.stubEnv("API_TOKEN", TOKEN);
  db = await createTestDb();
  setDbForTests(db);
});
afterEach(() => {
  setDbForTests(null);
  vi.unstubAllEnvs();
});

test("どの設定 API も未ログインは 401。Bearer のショートカットでも使えない", async () => {
  for (const headers of [{}, bearer]) {
    expect((await GET(req("GET", undefined, headers))).status).toBe(401);
    expect((await PATCH(req("PATCH", { dailyCap: 4 }, headers))).status).toBe(401);
    expect((await EXPORT(req("GET", undefined, headers))).status).toBe(401);
    expect((await PUSH_STATUS(req("POST", { endpoint: "https://push.example/a" }, headers))).status).toBe(401);
    expect((await DELETE_PASSKEY(req("DELETE", undefined, headers), idParams("x"))).status).toBe(401);
  }
});

test("GET：既定値、ショートカットの最後、パスキーの一覧（秘密は含まない）", async () => {
  const res = await GET(req("GET"));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ settings: { morningTime: "07:30", nightTime: "23:00", dailyCap: 3 }, shortcutLastAt: null, passkeys: [] });

  await db.insert(memos).values({ rawText: "web", source: "web", sortKey: 1, createdAt: new Date("2026-12-16T01:00:00Z") });
  await db.insert(memos).values({ rawText: "古い", source: "shortcut", sortKey: 2, createdAt: new Date("2026-12-10T01:00:00Z") });
  await db.insert(memos).values({ rawText: "新しい", source: "shortcut", sortKey: 3, createdAt: new Date("2026-12-15T23:02:00Z") });
  await db.insert(passkeys).values([
    { id: "pk_a", publicKey: "PUBKEY", name: "iPhone", secretTag: passkeyEpochTag(), createdAt: new Date("2026-12-13T00:00:00Z"), lastUsedAt: new Date("2026-12-16T00:00:00Z") },
    { id: "pk_b", publicKey: "PUBKEY", name: "", secretTag: passkeyEpochTag(), createdAt: new Date("2026-12-14T00:00:00Z") },
    { id: "pk_old", publicKey: "PUBKEY", name: "別の鍵", secretTag: "other-epoch" }, // revoked by a SESSION_SECRET change: not listed
  ]);
  const body = await (await GET(req("GET"))).json();
  expect(body.shortcutLastAt).toBe("2026-12-15T23:02:00.000Z");
  expect(body.passkeys).toEqual([
    { id: "pk_a", name: "iPhone", createdAt: "2026-12-13T00:00:00.000Z", lastUsedAt: "2026-12-16T00:00:00.000Z" },
    { id: "pk_b", name: "", createdAt: "2026-12-14T00:00:00.000Z", lastUsedAt: null },
  ]);
  expect(JSON.stringify(body)).not.toContain("PUBKEY");
});

test("PATCH：送った項目だけ変わり、返りは新しい settings", async () => {
  const res = await PATCH(req("PATCH", { morningTime: "08:15" }));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ settings: { morningTime: "08:15", nightTime: "23:00", dailyCap: 3 } });
  expect((await (await PATCH(req("PATCH", { dailyCap: 5, nightTime: "22:45" }))).json()).settings).toEqual({ morningTime: "08:15", nightTime: "22:45", dailyCap: 5 });
  const [row] = await db.select().from(settings);
  expect([row.morningTime, row.nightTime, row.dailyCap, row.reminderFactor]).toEqual(["08:15", "22:45", 5, 1]);
});

test("PATCH：15分単位でない時刻、HH:MM でない値、範囲外の上限、知らない項目、空は 400 で何も変えない", async () => {
  const bad: unknown[] = [
    { morningTime: "07:20" },
    { nightTime: "23:59" },
    { morningTime: "7:30" },
    { morningTime: "24:00" },
    { morningTime: 730 },
    { dailyCap: 1 },
    { dailyCap: 6 },
    { dailyCap: 3.5 },
    { dailyCap: "3" },
    { reminderFactor: 2 },
    { dailyCap: 4, extra: true },
    {},
    [],
    null,
  ];
  for (const b of bad) expect((await PATCH(req("PATCH", b))).status, JSON.stringify(b)).toBe(400);
  expect((await PATCH(new Request("http://localhost/api/settings", { method: "PATCH", headers: { cookie: cookie() }, body: "{" }))).status).toBe(400);
  expect((await (await GET(req("GET"))).json()).settings).toEqual({ morningTime: "07:30", nightTime: "23:00", dailyCap: 3 });
});

test("PATCH：朝と夜は同じ時刻にできない（保存済みの値と合わせて判定する）", async () => {
  expect((await PATCH(req("PATCH", { morningTime: "23:00" }))).status).toBe(400); // night is 23:00
  expect((await PATCH(req("PATCH", { nightTime: "07:30" }))).status).toBe(400); // morning is 07:30
  expect((await PATCH(req("PATCH", { morningTime: "09:00", nightTime: "09:00" }))).status).toBe(400);
  expect((await PATCH(req("PATCH", { morningTime: "23:00", nightTime: "22:00" }))).status).toBe(200); // swapped in one request
  expect((await (await GET(req("GET"))).json()).settings).toMatchObject({ morningTime: "23:00", nightTime: "22:00" });
});

test("DELETE /api/passkeys/[id]：消えて、もう一度は 404。ほかのパスキーは残る", async () => {
  await db.insert(passkeys).values([
    { id: "a-b_c", publicKey: "k", secretTag: passkeyEpochTag() },
    { id: "keep", publicKey: "k", secretTag: passkeyEpochTag() },
  ]);
  expect((await DELETE_PASSKEY(req("DELETE"), idParams("a-b_c"))).status).toBe(200);
  expect((await DELETE_PASSKEY(req("DELETE"), idParams("a-b_c"))).status).toBe(404);
  expect((await DELETE_PASSKEY(req("DELETE"), idParams("never"))).status).toBe(404);
  expect((await db.select().from(passkeys)).map((p) => p.id)).toEqual(["keep"]);
});

test("POST /api/push/status：購読の最後に届いた時刻。未登録は null、形が違えば 400", async () => {
  await db.insert(pushSubscriptions).values([
    { endpoint: "https://push.example/a", p256dh: "p", auth: "a", lastSuccessAt: new Date("2026-12-16T22:30:00Z") },
    { endpoint: "https://push.example/b", p256dh: "p", auth: "a" },
  ]);
  const at = async (endpoint: string) => (await (await PUSH_STATUS(req("POST", { endpoint }))).json()).lastSuccessAt;
  expect(await at("https://push.example/a")).toBe("2026-12-16T22:30:00.000Z");
  expect(await at("https://push.example/b")).toBeNull();
  expect(await at("https://push.example/none")).toBeNull();
  expect((await PUSH_STATUS(req("POST", {}))).status).toBe(400);
  expect((await PUSH_STATUS(req("POST", { endpoint: "" }))).status).toBe(400);
});

test("GET /api/export：メモ・付け足し・記録・質問・設定。パスキー・購読・通知・冪等キー・秘密は入らない", async () => {
  const [m] = await db
    .insert(memos)
    .values({ rawText: "歯医者を予約", source: "web", sortKey: 1, idempotencyKey: "IDEMP-MEMO-KEY" })
    .returning();
  await db.insert(memoNotes).values({ memoId: m.id, text: "木曜がいい", idempotencyKey: "IDEMP-NOTE-KEY" });
  await db.insert(events).values({ memoId: m.id, kind: "edited", payload: { field: "title" } });
  await db.insert(clarifications).values({ memoId: m.id, question: "どこの？", firstAskedOn: "2026-12-10", lastAskedOn: "2026-12-10" });
  await db.insert(passkeys).values({ id: "PASSKEY-ID-SECRET", publicKey: "PASSKEY-PUBLIC-KEY", secretTag: passkeyEpochTag() });
  await db.insert(pushSubscriptions).values({ endpoint: "https://push.example/ENDPOINT-SECRET", p256dh: "P256DH-SECRET", auth: "AUTH-SECRET" });
  await db.insert(notifications).values({ kind: "test", dedupeKey: "NOTIFICATION-DEDUPE", scheduledFor: new Date() });
  await PATCH(req("PATCH", { dailyCap: 4 }));

  const res = await EXPORT(req("GET"));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="atodeyaro-memo-\d{4}-\d{2}-\d{2}\.json"$/);
  expect(res.headers.get("content-type")).toContain("application/json");
  const text = await res.text();
  const body = JSON.parse(text);
  expect(Object.keys(body).sort()).toEqual(["clarifications", "events", "exportedAt", "memos", "notes", "settings", "version"]);
  expect(body.version).toBe(1);
  expect(Number.isNaN(Date.parse(body.exportedAt))).toBe(false);
  expect(body.memos.map((x: { rawText: string }) => x.rawText)).toEqual(["歯医者を予約"]);
  expect(body.notes.map((x: { text: string }) => x.text)).toEqual(["木曜がいい"]);
  expect(body.events).toHaveLength(1);
  expect(body.clarifications.map((x: { question: string }) => x.question)).toEqual(["どこの？"]);
  expect(body.settings).toMatchObject({ morningTime: "07:30", nightTime: "23:00", dailyCap: 4 });
  for (const secret of ["IDEMP", "PASSKEY", "ENDPOINT-SECRET", "P256DH", "AUTH-SECRET", "NOTIFICATION-DEDUPE", "idempotency", "publicKey", "p256dh"]) {
    expect(text, secret).not.toContain(secret);
  }
});
