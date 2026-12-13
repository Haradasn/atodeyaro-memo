import { expect, test } from "@playwright/test";
import type { CDPSession, Page } from "@playwright/test";

async function login(page: Page) {
  const res = await page.request.post("/api/login", { data: { password: "e2e-password-e2e-password" } });
  expect(res.ok()).toBe(true);
}

async function settled(page: Page) {
  await expect
    .poll(async () => ((await (await page.request.get("/api/memos")).json()).memos as { organizeStatus: string }[]).filter((m) => m.organizeStatus === "pending").length, {
      timeout: 20000,
    })
    .toBe(0);
}

async function resetMemos(page: Page) {
  const { memos } = await (await page.request.get("/api/memos")).json();
  for (const m of memos) await page.request.patch(`/api/memos/${m.id}`, { data: { status: "dropped" } });
}

/** A real touch drag from (x, y) by (dx, dy), through CDP, in small steps. */
async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const at = (t: number) => [{ x: x + dx * t, y: y + dy * t }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
  for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(i / 8) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** Counts GETs of `path` made from now on. */
function countGets(page: Page, path: string) {
  const state = { n: 0 };
  page.on("request", (r) => {
    if (r.method() === "GET" && new URL(r.url()).pathname === path) state.n++;
  });
  return state;
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await settled(page);
  await resetMemos(page);
});

test("ホーム：しきい値を超えて引っぱって離すと、一覧の取り直しが1回だけ走る（再読み込みはしない）", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".composer")).toBeVisible();
  await page.evaluate(() => ((window as unknown as { __marker: number }).__marker = 1));
  await page.waitForTimeout(500);
  const gets = countGets(page, "/api/memos");
  await drag(page, 200, 160, 0, 120);
  await expect.poll(() => gets.n).toBe(1);
  await expect(page.getByText("更新した", { exact: true })).toHaveCount(1); // the aria-live text
  await page.waitForTimeout(500);
  expect(gets.n).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBe(1);
});

test("ホーム：しきい値未満では取り直さない", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".composer")).toBeVisible();
  await page.waitForTimeout(500);
  const gets = countGets(page, "/api/memos");
  await drag(page, 200, 160, 0, 40);
  await page.waitForTimeout(600);
  expect(gets.n).toBe(0);
});

test("ホーム：詳細シートが開いているときは取り直さない", async ({ page }) => {
  await page.request.post("/api/memos", { data: { text: "牛乳を買う", source: "web", idempotencyKey: crypto.randomUUID() } });
  await settled(page);
  await page.goto("/");
  await page.locator("[data-memo-row]").filter({ hasText: "牛乳を買う" }).locator(".row-main").click();
  await expect(page.getByRole("dialog", { name: "メモの詳細" })).toBeVisible();
  await page.waitForTimeout(500);
  const gets = countGets(page, "/api/memos");
  await drag(page, 200, 20, 0, 140);
  await page.waitForTimeout(600);
  expect(gets.n).toBe(0);
});

test("ホーム：横スワイプでは取り直さない", async ({ page }) => {
  await page.request.post("/api/memos", { data: { text: "牛乳を買う", source: "web", idempotencyKey: crypto.randomUUID() } });
  await settled(page);
  await page.goto("/");
  const row = page.locator("[data-memo-row]").filter({ hasText: "牛乳を買う" });
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  await page.waitForTimeout(500);
  const gets = countGets(page, "/api/memos");
  // Sideways (not far enough to complete the memo, which would fetch on its own) with a downward drift past 64px.
  await drag(page, 60, box.y + box.height / 2, 75, 70);
  await page.waitForTimeout(600);
  expect(gets.n).toBe(0);
});

test("終わったもの：引っぱると履歴の取り直しが1回走る", async ({ page }) => {
  await page.goto("/history");
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.waitForTimeout(800);
  const gets = countGets(page, "/api/history");
  await drag(page, 200, 160, 0, 120);
  await expect.poll(() => gets.n).toBe(1);
  await page.waitForTimeout(500);
  expect(gets.n).toBe(1);
});

test("入力欄にフォーカスがないとき、visualViewport が動いても入力欄の位置は変わらない", async ({ page }) => {
  await page.goto("/");
  const composer = page.locator(".composer");
  await expect(composer).toBeVisible();
  const before = (await composer.boundingBox())!;
  // Pretend the visual viewport shrank (iOS bounce / address bar) while nothing is focused.
  await page.evaluate(() => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", { configurable: true, get: () => window.innerHeight - 60 });
    vv.dispatchEvent(new Event("resize"));
    vv.dispatchEvent(new Event("scroll"));
  });
  await page.waitForTimeout(300);
  const after = (await composer.boundingBox())!;
  expect(after.y).toBe(before.y);

  // With the composer focused (keyboard up) it does lift.
  await page.locator(".composer-input").focus();
  await page.evaluate(() => window.visualViewport!.dispatchEvent(new Event("resize")));
  await expect.poll(async () => (await composer.boundingBox())!.y).toBe(before.y - 60);
});
