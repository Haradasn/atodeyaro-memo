import { afterEach, expect, test } from "vitest";
import { createTestDb, getDb, setDbForTests } from "@/db/client";

afterEach(() => setDbForTests(null));

test("getDb は同じインスタンスを返し、setDbForTests で差し替えられる", async () => {
  expect(await getDb()).toBe(await getDb());
  const injected = await createTestDb();
  setDbForTests(injected);
  expect(await getDb()).toBe(injected);
});
