import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST as handler } from "@/app/api/logout/route";
import { signSession } from "@/lib/auth";

beforeEach(() => vi.stubEnv("SESSION_SECRET", "test-secret-test-secret-test-secret-01"));
afterEach(() => vi.unstubAllEnvs());

// The handler ignores the request (no session needed); pass one anyway to mirror a real call.
const POST = handler as (req: Request) => Promise<Response>;
const post = (cookie?: string) =>
  POST(new Request("http://localhost/api/logout", { method: "POST", headers: cookie ? { cookie } : {} }));

function expectCleared(res: Response) {
  expect(res.status).toBe(200);
  const c = (res.headers.get("set-cookie") ?? "").toLowerCase();
  for (const a of ["session=;", "httponly", "secure", "samesite=lax", "path=/", "max-age=0"]) expect(c).toContain(a);
}

test("Cookieなしでも200で session を消す", async () => {
  const res = await post();
  expectCleared(res);
  expect(await res.json()).toEqual({ ok: true });
});

test("有効なCookieがあっても200で session を消す", async () => {
  expectCleared(await post(`session=${signSession(new Date())}`));
});

test("壊れたCookieでも200", async () => {
  expectCleared(await post("session=garbage"));
});
