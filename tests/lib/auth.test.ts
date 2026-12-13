import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isAuthorized, signSession, verifySession } from "@/lib/auth";

const API_TOKEN = "test-api-token-test-api-token-0123";
const now = new Date("2026-01-01T00:00:00Z");
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const req = (headers: Record<string, string>) => new Request("http://localhost/api/x", { headers });

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "test-secret-test-secret-test-secret-01");
  vi.stubEnv("API_TOKEN", API_TOKEN);
});
afterEach(() => vi.unstubAllEnvs());

test("署名したセッションは検証を通る", () => expect(verifySession(signSession(now), now)).toBe(true));
test("179日後はまだ有効", () => expect(verifySession(signSession(now), addDays(now, 179))).toBe(true));
test("181日後は無効", () => expect(verifySession(signSession(now), addDays(now, 181))).toBe(false));
test("改ざんされたセッションは無効", () => expect(verifySession(signSession(now) + "x", now)).toBe(false));
test("別のシークレットで署名したものは無効", () => {
  const token = signSession(now);
  vi.stubEnv("SESSION_SECRET", "other-secret-other-secret-other-secret-01");
  expect(verifySession(token, now)).toBe(false);
});
test("未来に発行されたセッションは無効", () => expect(verifySession(signSession(addDays(now, 1)), now)).toBe(false));
test("壊れた値や空は例外にならず無効", () => {
  for (const t of [undefined, "", "garbage", "a.b", "1.", ".sig", "x".repeat(500)]) {
    expect(verifySession(t, now)).toBe(false);
  }
});
test("SESSION_SECRET が無ければ無効（例外にしない）", () => {
  const token = signSession(now);
  vi.stubEnv("SESSION_SECRET", "");
  expect(verifySession(token, now)).toBe(false);
});

test("正しいBearerは通る", () => expect(isAuthorized(req({ authorization: `Bearer ${API_TOKEN}` }))).toBe(true));
test("違うBearerは通らない", () => expect(isAuthorized(req({ authorization: "Bearer nope" }))).toBe(false));
test("何もなければ通らない", () => expect(isAuthorized(req({}))).toBe(false));
test("API_TOKEN が未設定なら空のBearerも通らない", () => {
  vi.stubEnv("API_TOKEN", "");
  expect(isAuthorized(req({ authorization: "Bearer " }))).toBe(false);
});
test("有効なセッションCookieは通る", () => {
  expect(isAuthorized(req({ cookie: `a=b; session=${signSession(new Date())}` }))).toBe(true);
});
test("壊れたセッションCookieは通らない", () => expect(isAuthorized(req({ cookie: "session=garbage" }))).toBe(false));
test("API_TOKEN が32文字未満なら正しいBearerでも通らない", () => {
  vi.stubEnv("API_TOKEN", "short-token");
  expect(isAuthorized(req({ authorization: "Bearer short-token" }))).toBe(false);
});
