import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

async function login(page: Page) {
  const res = await page.request.post("/api/login", { data: { password: "e2e-password-e2e-password" } });
  expect(res.ok()).toBe(true);
}

async function resetMemos(page: Page) {
  const { memos } = await (await page.request.get("/api/memos")).json();
  for (const m of memos) await page.request.patch(`/api/memos/${m.id}`, { data: { status: "dropped" } });
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await resetMemos(page);
});

test("保存直後は『整理中』、完了後は再読み込みなしでタイトルと理由に変わる", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("メモする…").fill("あれ調べとく");
  await page.getByPlaceholder("メモする…").press("Enter");
  const row = page.locator("[data-memo-row]");
  await expect(row).toContainText("「あれ調べとく」");
  await expect(row.getByText("整理中")).toBeVisible();
  await expect(row.locator("[data-memo-title]")).toHaveText("あれ調べとく（整理済み）", { timeout: 15000 });
  await expect(row.getByText("整理中")).toHaveCount(0);
  await expect(row).toContainText("今日メモした");
});

test("分類に切り替えると見出しと件数が出て、タップで畳め、選択は覚えられる", async ({ page }) => {
  for (const t of ["一つ目", "二つ目"]) {
    const res = await page.request.post("/api/memos", { data: { text: t, source: "web", idempotencyKey: crypto.randomUUID() } });
    expect(res.ok()).toBe(true);
  }
  await page.goto("/");
  await expect(page.getByRole("region", { name: "今日の3つ" })).toBeVisible();
  await page.getByRole("button", { name: "分類" }).click();
  await expect(page.getByRole("region", { name: "今日の3つ" })).toHaveCount(0);
  const head = page.getByRole("button", { name: /その他.*2件/ });
  await expect(head).toBeVisible();
  await expect(page.locator("[data-memo-row]")).toHaveCount(2);
  await head.click();
  await expect(page.locator("[data-memo-row]")).toHaveCount(0);
  await head.click();
  await expect(page.locator("[data-memo-row]")).toHaveCount(2);
  await page.reload();
  await expect(page.getByRole("button", { name: /その他.*2件/ })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("atodeyaro:view:v1"))).toBe("category");
  await page.getByRole("button", { name: "優先" }).click();
  await expect(page.getByRole("region", { name: "今日の3つ" })).toBeVisible();
});

test("整理中の間だけ3秒ごとに再取得し、オフライン中は取らない", async ({ page, context }) => {
  // a memo that stays pending: serve the list with the memo forced to pending
  await page.request.post("/api/memos", { data: { text: "止まったメモ", source: "web", idempotencyKey: crypto.randomUUID() } });
  let gets = 0;
  await page.route("**/api/memos", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    gets++;
    const res = await route.fetch();
    const body = await res.json();
    for (const m of body.memos) m.organizeStatus = "pending";
    await route.fulfill({ response: res, json: body });
  });
  await page.goto("/");
  await expect(page.getByText("整理中")).toBeVisible();
  const before = gets;
  await expect.poll(() => gets, { timeout: 9000 }).toBeGreaterThan(before);
  await context.setOffline(true);
  await page.waitForTimeout(500);
  const offlineAt = gets;
  await page.waitForTimeout(7000);
  expect(gets).toBe(offlineAt);
  await context.setOffline(false);
});

test("整理済みのメモだけなら再取得しない", async ({ page }) => {
  await page.request.post("/api/memos", { data: { text: "済んだメモ", source: "web", idempotencyKey: crypto.randomUUID() } });
  await page.goto("/");
  await expect(page.locator("[data-memo-title]")).toHaveText("済んだメモ（整理済み）", { timeout: 15000 });
  let gets = 0;
  await page.route("**/api/memos", (route) => {
    if (route.request().method() === "GET") gets++;
    return route.continue();
  });
  await page.waitForTimeout(7000);
  expect(gets).toBe(0);
});
