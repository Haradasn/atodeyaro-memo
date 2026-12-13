import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST } from "@/app/api/login/route";

const post = (body: unknown) =>
  POST(new Request("http://localhost/api/login", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(() => {
  vi.stubEnv("APP_PASSWORD", "hunter2");
  vi.stubEnv("SESSION_SECRET", "test-secret");
});
afterEach(() => vi.unstubAllEnvs());

test("正しいパスワードで200とSet-Cookie", async () => {
  const res = await post({ password: "hunter2" });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie") ?? "";
  expect(cookie).toContain("session=");
  for (const attr of ["HttpOnly", "Secure", "SameSite=lax", "Path=/", "Max-Age=15552000"]) {
    expect(cookie.toLowerCase()).toContain(attr.toLowerCase());
  }
});

test("違うパスワードで401、本文は {error:'unauthorized'} のみ", async () => {
  const res = await post({ password: "wrong" });
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: "unauthorized" });
  expect(res.headers.get("set-cookie")).toBeNull();
});

test("本文が壊れていても401", async () => {
  expect((await post("not json")).status).toBe(401);
  expect((await post({})).status).toBe(401);
});

test("APP_PASSWORD が未設定なら大きく失敗する", async () => {
  vi.stubEnv("APP_PASSWORD", "");
  await expect(post({ password: "" })).rejects.toThrow(/APP_PASSWORD/);
});

test("SESSION_SECRET が未設定なら大きく失敗する", async () => {
  vi.stubEnv("SESSION_SECRET", "");
  await expect(post({ password: "hunter2" })).rejects.toThrow(/SESSION_SECRET/);
});
