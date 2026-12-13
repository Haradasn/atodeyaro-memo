import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestDb, setDbForTests, type Db } from "@/db/client";
import { pushSubscriptions } from "@/db/schema";
import { signSession, SESSION_COOKIE } from "@/lib/auth";
import { setPushSenderForTests, type PushTarget } from "@/notify/push";
import { GET as KEY } from "@/app/api/push/key/route";
import { DELETE as UNSUB, POST as SUB } from "@/app/api/push/subscriptions/route";
import { POST as TEST } from "@/app/api/push/test/route";

let db: Db;
const sent: { target: PushTarget; payload: string }[] = [];
const cookie = () => `${SESSION_COOKIE}=${signSession(new Date())}`;
const req = (method: string, body?: unknown, headers: Record<string, string> = { cookie: cookie() }) =>
  new Request("http://localhost/api/push", { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
const sub = (endpoint = "https://push.example/abc") => ({ endpoint, keys: { p256dh: "p", auth: "a" } });

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", "s".repeat(40));
  vi.stubEnv("API_TOKEN", "t".repeat(40));
  vi.stubEnv("VAPID_PUBLIC_KEY", "pub");
  vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
  vi.stubEnv("VAPID_SUBJECT", "mailto:me@example.com");
  db = await createTestDb();
  setDbForTests(db);
  sent.length = 0;
  setPushSenderForTests(async (target, payload) => {
    sent.push({ target, payload });
  });
});
afterEach(() => {
  setPushSenderForTests(undefined);
  setDbForTests(null);
  vi.unstubAllEnvs();
});

test("公開鍵はログイン中だけ。鍵が無ければ 503", async () => {
  expect((await KEY(req("GET", undefined, {}))).status).toBe(401);
  expect(await (await KEY(req("GET"))).json()).toEqual({ publicKey: "pub" });
  vi.stubEnv("VAPID_PRIVATE_KEY", "");
  expect((await KEY(req("GET"))).status).toBe(503);
});

test("購読の登録は Cookie だけ。API トークンでは登録できない", async () => {
  expect((await SUB(req("POST", sub(), { authorization: `Bearer ${"t".repeat(40)}` }))).status).toBe(401);
  expect((await SUB(req("POST", sub()))).status).toBe(201);
  expect((await SUB(req("POST", sub()))).status).toBe(201); // same endpoint: updated, not duplicated
  expect(await db.select().from(pushSubscriptions)).toHaveLength(1);
  expect((await SUB(req("POST", { endpoint: "http://insecure", keys: { p256dh: "p", auth: "a" } }))).status).toBe(400);
});

test("購読の解除", async () => {
  await SUB(req("POST", sub()));
  expect((await UNSUB(req("DELETE", { endpoint: sub().endpoint }))).status).toBe(200);
  expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
});

test("テスト通知は登録した端末すべてに届く。410 の端末は消える", async () => {
  await SUB(req("POST", sub("https://push.example/a")));
  await SUB(req("POST", sub("https://push.example/gone")));
  setPushSenderForTests(async (target) => {
    if (target.endpoint.endsWith("gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
  });
  const res = await TEST(req("POST"));
  expect(await res.json()).toEqual({ delivered: 1 });
  const left = await db.select().from(pushSubscriptions);
  expect(left.map((s) => s.endpoint)).toEqual(["https://push.example/a"]);
});
