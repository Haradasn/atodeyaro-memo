import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestDb, getDb, setDbForTests } from "@/db/client";
import { passkeys } from "@/db/schema";
import { POST as registerOptions } from "@/app/api/passkeys/register/options/route";
import { POST as registerVerify } from "@/app/api/passkeys/register/verify/route";
import { POST as loginOptions } from "@/app/api/passkeys/login/options/route";
import { POST as loginVerify } from "@/app/api/passkeys/login/verify/route";
import { DELETE as deletePasskey } from "@/app/api/passkeys/[id]/route";
import { passkeyEpochTag, signChallenge, signSession } from "@/lib/auth";
import { addPasskey } from "@/passkeys/repo";

const ORIGIN = "http://localhost";
const SECRET = "s".repeat(40);
const sessionCookie = () => `session=${signSession(new Date())}`;

const req = (path: string, init: { cookie?: string; body?: unknown; origin?: string | null } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.origin !== null) headers.origin = init.origin ?? ORIGIN;
  return new Request(`${ORIGIN}${path}`, { method: "POST", headers, body: JSON.stringify(init.body ?? {}) });
};
const setCookies = (res: Response) => res.headers.getSetCookie();
const chalCookie = (res: Response) => setCookies(res).find((c) => c.startsWith("pk_chal="))!;
const pair = (setCookie: string) => setCookie.split(";")[0];

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("APP_ORIGIN", "");
  setDbForTests(await createTestDb());
});
afterEach(() => {
  setDbForTests(null);
  vi.unstubAllEnvs();
});

// ---- a software authenticator, enough to produce a valid assertion --------------------------
function makeCredential(counter = 0) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const x = Buffer.from(jwk.x!, "base64url");
  const y = Buffer.from(jwk.y!, "base64url");
  const cose = Buffer.concat([Buffer.from("a50102032620012158", "hex"), Buffer.from([32]), x, Buffer.from("225820", "hex"), y]);
  return { id: Buffer.from("credential-id-credential-id").toString("base64url"), cose, privateKey, counter };
}
function assertion(c: ReturnType<typeof makeCredential>, challenge: string, counter: number, origin = ORIGIN) {
  const flags = Buffer.from([0x05]); // user present + user verified
  const count = Buffer.alloc(4);
  count.writeUInt32BE(counter);
  const authData = Buffer.concat([createHash("sha256").update("localhost").digest(), flags, count]);
  const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
  const signed = Buffer.concat([authData, createHash("sha256").update(clientDataJSON).digest()]);
  return {
    id: c.id,
    rawId: c.id,
    type: "public-key",
    clientExtensionResults: {},
    response: {
      authenticatorData: authData.toString("base64url"),
      clientDataJSON: clientDataJSON.toString("base64url"),
      signature: sign("sha256", signed, c.privateKey).toString("base64url"),
    },
  };
}
async function store(c: ReturnType<typeof makeCredential>, counter: number) {
  const db = await getDb();
  await db.insert(passkeys).values({ id: c.id, publicKey: c.cose.toString("base64url"), counter, transports: "internal", secretTag: passkeyEpochTag() });
}
async function loginChallenge() {
  const res = await loginOptions(req("/api/passkeys/login/options", { origin: ORIGIN }));
  const { challenge } = (await res.json()) as { challenge: string };
  return { challenge, cookie: pair(chalCookie(res)) };
}

// ---- register -------------------------------------------------------------------------------
test("register/options と register/verify は未ログインだと 401", async () => {
  expect((await registerOptions(req("/api/passkeys/register/options"))).status).toBe(401);
  expect((await registerVerify(req("/api/passkeys/register/verify"))).status).toBe(401);
});

test("register/options：必須の設定、既存の登録は excludeCredentials、チャレンジ Cookie の属性", async () => {
  const c = makeCredential();
  await store(c, 0);
  const res = await registerOptions(req("/api/passkeys/register/options", { cookie: sessionCookie() }));
  expect(res.status).toBe(200);
  const o = await res.json();
  expect(o.rp).toMatchObject({ id: "localhost", name: "あとでやろメモ" });
  expect(o.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
  expect(o.excludeCredentials.map((e: { id: string }) => e.id)).toEqual([c.id]);
  const cookie = chalCookie(res);
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("SameSite=Strict");
  expect(cookie).toContain("Path=/api/passkeys");
  expect(cookie).toContain("Max-Age=300");
});

test("register/verify：チャレンジ Cookie なし・期限切れ・別の目的・改ざんは 400 で、Cookie は消される", async () => {
  const session = sessionCookie();
  const expired = signChallenge("abc", "register", new Date(Date.now() - 10 * 60_000));
  const wrongPurpose = signChallenge("abc", "login", new Date());
  const good = signChallenge("abc", "register", new Date());
  const tampered = `${good.slice(0, -1)}${good.endsWith("0") ? "1" : "0"}`;
  for (const chal of [undefined, expired, wrongPurpose, tampered, "garbage"]) {
    const cookie = chal ? `${session}; pk_chal=${chal}` : session;
    const res = await registerVerify(req("/api/passkeys/register/verify", { cookie, body: { id: "x" } }));
    expect(res.status).toBe(400);
    expect(setCookies(res).join()).toContain("pk_chal=; HttpOnly; Secure; SameSite=Strict; Path=/api/passkeys; Max-Age=0");
  }
  expect(await (await getDb()).select().from(passkeys)).toHaveLength(0);
});

test("register/verify：有効なチャレンジでも中身が不正なら保存しない", async () => {
  const chal = signChallenge("abc", "register", new Date());
  const res = await registerVerify(
    req("/api/passkeys/register/verify", { cookie: `${sessionCookie()}; pk_chal=${chal}`, body: { id: "x", response: {} } }),
  );
  expect(res.status).toBe(400);
  expect(await (await getDb()).select().from(passkeys)).toHaveLength(0);
});

// ---- login ----------------------------------------------------------------------------------
test("login/options は未ログインでも 200、allowCredentials は空、userVerification は required", async () => {
  const res = await loginOptions(req("/api/passkeys/login/options"));
  expect(res.status).toBe(200);
  const o = await res.json();
  expect(o.rpId).toBe("localhost");
  expect(o.allowCredentials ?? []).toEqual([]);
  expect(o.userVerification).toBe("required");
  expect(chalCookie(res)).toContain("Max-Age=300");
});

test("login/verify：チャレンジ Cookie なし・期限切れ・別の目的・知らない鍵は 401（詳細なし）で session を出さない", async () => {
  const c = makeCredential();
  await store(c, 0);
  const a = assertion(c, "abc", 1);
  const bad = [
    undefined,
    `pk_chal=${signChallenge("abc", "login", new Date(Date.now() - 10 * 60_000))}`,
    `pk_chal=${signChallenge("abc", "register", new Date())}`,
    `pk_chal=${signChallenge("different", "login", new Date())}`, // genuine cookie, but not the challenge that was signed
  ];
  for (const cookie of bad) {
    const res = await loginVerify(req("/api/passkeys/login/verify", { cookie, body: a }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(setCookies(res).join()).not.toContain("session=");
    expect(setCookies(res).join()).toContain("pk_chal=; HttpOnly; Secure; SameSite=Strict; Path=/api/passkeys; Max-Age=0");
  }
  const unknown = makeCredential();
  const { challenge, cookie } = await loginChallenge();
  expect((await loginVerify(req("/api/passkeys/login/verify", { cookie, body: assertion(unknown, challenge, 1) }))).status).toBe(401);
});

test("login/verify：別のオリジンの署名は 401", async () => {
  const c = makeCredential();
  await store(c, 0);
  const { challenge, cookie } = await loginChallenge();
  const res = await loginVerify(req("/api/passkeys/login/verify", { cookie, body: assertion(c, challenge, 1, "http://evil.example") }));
  expect(res.status).toBe(401);
});

test("login/verify 成功：session Cookie（パスワードと同じ属性）、チャレンジは消え、counter と last_used_at が更新される", async () => {
  const c = makeCredential();
  await store(c, 0);
  const { challenge, cookie } = await loginChallenge();
  const res = await loginVerify(req("/api/passkeys/login/verify", { cookie, body: assertion(c, challenge, 5) }));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  const session = setCookies(res).find((x) => x.startsWith("session="))!;
  expect(session).toContain("HttpOnly");
  expect(session).toContain("Secure");
  expect(session).toContain("SameSite=Lax");
  expect(session).toContain("Path=/");
  expect(session).toContain("Max-Age=15552000");
  expect(setCookies(res).join()).toContain("pk_chal=; HttpOnly; Secure; SameSite=Strict; Path=/api/passkeys; Max-Age=0");
  const [row] = await (await getDb()).select().from(passkeys);
  expect(row.counter).toBe(5);
  expect(row.lastUsedAt).not.toBeNull();
});

test("login/verify：counter が戻っていれば 401（保存 5 → 受信 4 / 0）。保存 0 の端末は 0 のままでも通る", async () => {
  const c = makeCredential();
  await store(c, 5);
  for (const received of [4, 0]) {
    const t = await loginChallenge();
    expect((await loginVerify(req("/api/passkeys/login/verify", { cookie: t.cookie, body: assertion(c, t.challenge, received) }))).status).toBe(401);
  }
  const z = makeCredential();
  await store({ ...z, id: "zero" }, 0);
  const second = await loginChallenge();
  const zr = { ...assertion(z, second.challenge, 0), id: "zero", rawId: "zero" };
  expect((await loginVerify(req("/api/passkeys/login/verify", { cookie: second.cookie, body: zr }))).status).toBe(200);
});

// ---- who may register, and revocation -------------------------------------------------------
test("register は Bearer API_TOKEN では 401（セッション Cookie だけ）", async () => {
  vi.stubEnv("API_TOKEN", "t".repeat(40));
  const bearer = { authorization: `Bearer ${"t".repeat(40)}` };
  const mk = (path: string) => new Request(`${ORIGIN}${path}`, { method: "POST", headers: { ...bearer, origin: ORIGIN }, body: "{}" });
  expect((await registerOptions(mk("/api/passkeys/register/options"))).status).toBe(401);
  expect((await registerVerify(mk("/api/passkeys/register/verify"))).status).toBe(401);
});

test("SESSION_SECRET を変えると登録済みのパスキーは使えなくなり、新しい登録の除外にも入らない", async () => {
  const c = makeCredential();
  await addPasskey(await getDb(), { id: c.id, publicKey: c.cose.toString("base64url"), counter: 0, transports: [], name: "" });
  const ok = await loginChallenge();
  expect((await loginVerify(req("/api/passkeys/login/verify", { cookie: ok.cookie, body: assertion(c, ok.challenge, 1) }))).status).toBe(200);

  vi.stubEnv("SESSION_SECRET", "z".repeat(40));
  const t = await loginChallenge();
  const res = await loginVerify(req("/api/passkeys/login/verify", { cookie: t.cookie, body: assertion(c, t.challenge, 2) }));
  expect(res.status).toBe(401);
  expect(setCookies(res).join()).not.toContain("session=");
  const reg = await registerOptions(req("/api/passkeys/register/options", { cookie: `session=${signSession(new Date())}` }));
  expect((await reg.json()).excludeCredentials ?? []).toEqual([]);
});

test("500（APP_ORIGIN なし）でもチャレンジ Cookie は消す", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const res = await loginVerify(req("/api/passkeys/login/verify", { origin: "https://evil.example" }));
  expect(res.status).toBe(500);
  expect(setCookies(res).join()).toContain("pk_chal=; HttpOnly; Secure; SameSite=Strict; Path=/api/passkeys; Max-Age=0");
  err.mockRestore();
});

// ---- deleting ---------------------------------------------------------------------------------
test("消したパスキーではログインできない。消す前は入れる", async () => {
  const c = makeCredential();
  await store(c, 0);
  const before = await loginChallenge();
  expect((await loginVerify(req("/api/passkeys/login/verify", { cookie: before.cookie, body: assertion(c, before.challenge, 1) }))).status).toBe(200);

  const del = await deletePasskey(
    new Request(`${ORIGIN}/api/passkeys/${encodeURIComponent(c.id)}`, { method: "DELETE", headers: { cookie: sessionCookie() } }),
    { params: Promise.resolve({ id: c.id }) },
  );
  expect(del.status).toBe(200);
  expect(await (await getDb()).select().from(passkeys)).toHaveLength(0);

  const after = await loginChallenge();
  const res = await loginVerify(req("/api/passkeys/login/verify", { cookie: after.cookie, body: assertion(c, after.challenge, 2) }));
  expect(res.status).toBe(401);
  expect(setCookies(res).join()).not.toContain("session=");
});

// ---- RP resolution --------------------------------------------------------------------------
test("APP_ORIGIN があればそれが RP ID（リクエストの Origin は見ない）", async () => {
  vi.stubEnv("APP_ORIGIN", "https://memo.example.com");
  const res = await loginOptions(req("/api/passkeys/login/options", { origin: "https://evil.example" }));
  expect((await res.json()).rpId).toBe("memo.example.com");
});

test("本番で APP_ORIGIN が無ければ 500（Origin ヘッダは信用しない）", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const res = await loginOptions(req("/api/passkeys/login/options", { origin: "https://evil.example" }));
  expect(res.status).toBe(500);
  expect(err).toHaveBeenCalled();
  const reg = await registerOptions(req("/api/passkeys/register/options", { cookie: sessionCookie() }));
  expect(reg.status).toBe(500);
  err.mockRestore();
});

test("開発では APP_ORIGIN も Origin も無ければ 500", async () => {
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  expect((await loginOptions(req("/api/passkeys/login/options", { origin: null }))).status).toBe(500);
  err.mockRestore();
});
