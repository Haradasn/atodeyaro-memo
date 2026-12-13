import { afterEach, expect, test, vi } from "vitest";
import { createTestDb, getDb, setDbForTests } from "@/db/client";

afterEach(() => setDbForTests(null));

test("getDb は同じインスタンスを返し、setDbForTests で差し替えられる", async () => {
  expect(await getDb()).toBe(await getDb());
  const injected = await createTestDb();
  setDbForTests(injected);
  expect(await getDb()).toBe(injected);
});

test("Vercel 上で pglite: の DATABASE_URL は失敗させる", async () => {
  const g = globalThis as { __memoDb?: Promise<unknown> };
  const saved = g.__memoDb;
  g.__memoDb = undefined;
  vi.stubEnv("DATABASE_URL", "pglite:memory");
  vi.stubEnv("VERCEL", "1");
  try {
    await expect(getDb()).rejects.toThrow(/pglite/);
  } finally {
    vi.unstubAllEnvs();
    g.__memoDb = saved;
  }
});
