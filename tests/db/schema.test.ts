import { expect, test } from "vitest";
import { createTestDb } from "@/db/client";
import { memos } from "@/db/schema";

test("memos に挿入でき、既定値が入る", async () => {
  const db = await createTestDb();
  const [m] = await db.insert(memos).values({ rawText: "電球を買う", sortKey: 1000, source: "web" }).returning();
  expect(m.status).toBe("open");
  expect(m.appliedRuleIds).toEqual([]);
});

test("idempotencyKey は一意", async () => {
  const db = await createTestDb();
  await db.insert(memos).values({ rawText: "a", sortKey: 1, source: "web", idempotencyKey: "k1" });
  await expect(
    db.insert(memos).values({ rawText: "b", sortKey: 2, source: "web", idempotencyKey: "k1" }),
  ).rejects.toThrow();
});
