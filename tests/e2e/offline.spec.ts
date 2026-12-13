import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

// Offline is simulated by aborting /api/*; the service worker is production-only and not involved here.
const goOffline = (page: Page) => page.route("**/api/**", (route) => route.abort());
const goOnline = async (page: Page) => {
  await page.unroute("**/api/**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
};
const serverTitles = async (page: Page) =>
  ((await (await page.request.get("/api/memos")).json()).memos as { rawText: string }[]).map((m) => m.rawText);

async function login(page: Page) {
  const res = await page.request.post("/api/login", { data: { password: "e2e-password" } });
  expect(res.ok()).toBe(true);
}

async function resetMemos(page: Page) {
  const { memos } = await (await page.request.get("/api/memos")).json();
  for (const m of memos) await page.request.patch(`/api/memos/${m.id}`, { data: { status: "dropped" } });
}

async function addMemo(page: Page, text: string) {
  const res = await page.request.post("/api/memos", {
    data: { text, source: "web", idempotencyKey: crypto.randomUUID() },
  });
  expect(res.ok()).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await resetMemos(page);
  await page.goto("/login"); // an origin to clear storage on
  await page.evaluate(() => localStorage.clear());
});

test("オフラインで完了 → 再読み込みしても消えたまま → オンライン復帰で送信される", async ({ page }) => {
  await addMemo(page, "歯医者を予約する");
  await addMemo(page, "田中さんに返信");
  await page.goto("/");
  await expect(page.getByText("歯医者を予約する")).toBeVisible();

  await goOffline(page);
  await page.getByRole("button", { name: "完了" }).first().click();
  await expect(page.getByText("歯医者を予約する")).toHaveCount(0);

  await page.reload();
  await expect(page.getByText("田中さんに返信")).toBeVisible();
  await expect(page.getByText("歯医者を予約する")).toHaveCount(0);
  expect(await serverTitles(page)).toContain("歯医者を予約する");

  await goOnline(page);
  await expect.poll(() => serverTitles(page)).toEqual(["田中さんに返信"]);
  await expect(page.getByText("歯医者を予約する")).toHaveCount(0);
});

test("2回目に開くと、APIの応答前にキャッシュの一覧が描かれている", async ({ page }) => {
  await addMemo(page, "キャッシュから出る");
  await page.goto("/");
  await expect(page.getByText("キャッシュから出る")).toBeVisible();

  await page.route("**/api/memos", async (route) => {
    if (route.request().method() === "GET") await new Promise((r) => setTimeout(r, 2000));
    await route.continue();
  });
  await page.reload();
  await expect(page.getByText("キャッシュから出る")).toBeVisible({ timeout: 1000 });
});

test("オフラインで完了 → 元に戻す → 送られたあとも残っている", async ({ page }) => {
  await addMemo(page, "戻すメモ");
  await page.goto("/");
  await expect(page.getByText("戻すメモ")).toBeVisible();

  await goOffline(page);
  await page.getByRole("button", { name: "完了" }).first().click();
  await expect(page.getByText("戻すメモ")).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.getByText("戻すメモ")).toBeVisible();

  await goOnline(page);
  await page.waitForTimeout(500);
  await expect.poll(() => serverTitles(page)).toEqual(["戻すメモ"]);
  await expect(page.getByText("戻すメモ")).toBeVisible();
});

test("オフラインでメモする → すぐ一覧に出て、復帰で一度だけ送られる", async ({ page }) => {
  await addMemo(page, "先にあるメモ");
  await page.goto("/");
  await expect(page.getByText("先にあるメモ")).toBeVisible();

  await goOffline(page);
  await page.getByPlaceholder("メモする…").fill("電球を買う");
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "メモった" })).toBeVisible();
  await expect(page.locator("[data-memo-title]")).toHaveText(["先にあるメモ", "電球を買う"]);

  await page.reload();
  await expect(page.locator("[data-memo-title]")).toHaveText(["先にあるメモ", "電球を買う"]);

  await goOnline(page);
  await expect.poll(() => serverTitles(page)).toEqual(["先にあるメモ", "電球を買う"]);
  await expect(page.locator("[data-memo-title]")).toHaveText(["先にあるメモ", "電球を買う"]);
});

test("オフラインで作ったメモを完了にすると、送られずに消える（元に戻すで復活）", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("いまは何もない")).toBeVisible();
  await goOffline(page);
  await page.getByPlaceholder("メモする…").fill("作ってすぐ消す");
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByText("作ってすぐ消す")).toBeVisible();
  await page.getByRole("button", { name: "完了" }).click();
  await expect(page.getByText("作ってすぐ消す")).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.getByText("作ってすぐ消す")).toBeVisible();
  await goOnline(page);
  await expect.poll(() => serverTitles(page)).toEqual(["作ってすぐ消す"]);
});

test("最初の読み込みに失敗した状態でメモしても、偽の一覧にならず復帰で本当の一覧が出る", async ({ page }) => {
  await addMemo(page, "サーバーにある");
  await goOffline(page);
  await page.goto("/");
  await page.getByPlaceholder("メモする…").fill("手元のメモ");
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByText("手元のメモ")).toBeVisible();
  await expect(page.getByText("残り")).toHaveCount(0); // no count: the list is not loaded

  await goOnline(page);
  await expect(page.locator("[data-memo-title]")).toHaveText(["サーバーにある", "手元のメモ"]);
  await expect(page.getByText("残り2")).toBeVisible();
});
