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

/** Nothing is expected to happen: give a wrong request a moment to show up (one round trip through the page and back). */
const quiet = (page: Page) => page.evaluate(() => new Promise((r) => setTimeout(r, 400)));

/** Pretend the on-screen keyboard is up (the visual viewport is 300px shorter than the window). */
const raiseKeyboard = (page: Page) =>
  page.evaluate(() => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", { configurable: true, get: () => window.innerHeight - 300 });
    vv.dispatchEvent(new Event("resize"));
  });

test.beforeEach(async ({ page }) => {
  await login(page);
  await settled(page);
  await resetMemos(page);
});

test("ホーム：しきい値を超えて引っぱって離すと、一覧の取り直しが1回だけ走る（再読み込みはしない）", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".composer")).toBeVisible();
  await page.evaluate(() => ((window as unknown as { __marker: number }).__marker = 1));
  await page.waitForLoadState("networkidle");
  const gets = countGets(page, "/api/memos");
  await drag(page, 200, 160, 0, 180);
  await expect.poll(() => gets.n).toBe(1);
  await expect(page.getByText("更新した", { exact: true })).toHaveCount(1); // the aria-live text
  await quiet(page);
  expect(gets.n).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBe(1);
});

test("ホーム：しきい値未満では取り直さない", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".composer")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const gets = countGets(page, "/api/memos");
  await drag(page, 200, 160, 0, 80);
  await quiet(page);
  expect(gets.n).toBe(0);
});

test("ホーム：詳細シートが開いているときは取り直さない", async ({ page }) => {
  await page.request.post("/api/memos", { data: { text: "牛乳を買う", source: "web", idempotencyKey: crypto.randomUUID() } });
  await settled(page);
  await page.goto("/");
  await page.locator("[data-memo-row]").filter({ hasText: "牛乳を買う" }).locator(".row-main").click();
  await expect(page.getByRole("dialog", { name: "メモの詳細" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const gets = countGets(page, "/api/memos");
  await drag(page, 200, 20, 0, 200);
  await quiet(page);
  expect(gets.n).toBe(0);
});

test("ホーム：横スワイプでは取り直さない", async ({ page }) => {
  await page.request.post("/api/memos", { data: { text: "牛乳を買う", source: "web", idempotencyKey: crypto.randomUUID() } });
  await settled(page);
  await page.goto("/");
  const row = page.locator("[data-memo-row]").filter({ hasText: "牛乳を買う" });
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  await page.waitForLoadState("networkidle");
  const gets = countGets(page, "/api/memos");
  // Sideways (not far enough to complete the memo, which would fetch on its own) with a downward drift past 64px.
  await drag(page, 60, box.y + box.height / 2, 75, 70);
  await quiet(page);
  expect(gets.n).toBe(0);
});

test("終わったもの：引っぱると履歴の取り直しが1回走る", async ({ page }) => {
  await page.goto("/history");
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const gets = countGets(page, "/api/history");
  await drag(page, 200, 160, 0, 180);
  await expect.poll(() => gets.n).toBe(1);
  await quiet(page);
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
  await quiet(page);
  const after = (await composer.boundingBox())!;
  expect(after.y).toBe(before.y);

  // With the composer focused (keyboard up) it does lift.
  await page.locator(".composer-input").focus();
  await page.evaluate(() => window.visualViewport!.dispatchEvent(new Event("resize")));
  await expect.poll(async () => (await composer.boundingBox())!.y).toBe(before.y - 60);
});

test("ホーム：入力欄にフォーカスがありキーボードが出ているときは取り直さない。キーボードが閉じていれば引っぱれる", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.locator(".composer-input").focus();
  await raiseKeyboard(page);
  const gets = countGets(page, "/api/memos");
  await drag(page, 200, 160, 0, 180);
  await quiet(page);
  expect(gets.n).toBe(0);

  // Still focused, but the keyboard was dismissed: the pull works again.
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, "height", { configurable: true, get: () => window.innerHeight });
  });
  await drag(page, 200, 160, 0, 180);
  await expect.poll(() => gets.n).toBe(1);
});

test("ホーム：取り直しに失敗したら、上の印のところに「うまくいかなかった」が出る（更新したとは言わない）", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.route("**/api/memos", (route) =>
    route.request().method() === "GET" ? route.fulfill({ status: 500, json: {} }) : route.continue(),
  );
  await drag(page, 200, 160, 0, 180);
  await expect(page.locator(".pull")).toContainText("うまくいかなかった");
  await expect(page.locator('[aria-live="polite"]')).toHaveText("うまくいかなかった");
  await expect(page.getByText("更新した", { exact: true })).toHaveCount(0);
  await expect(page.locator(".pull")).toHaveCSS("opacity", "0"); // and it goes away by itself
});

test("終わったもの：取り直しに失敗したら、同じところに「うまくいかなかった」が出る", async ({ page }) => {
  await page.goto("/history");
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.route("**/api/history*", (route) => route.fulfill({ status: 500, json: {} }));
  await drag(page, 200, 160, 0, 180);
  await expect(page.locator(".pull")).toContainText("うまくいかなかった");
});

test("ホーム：同期の最中に引っぱると、その同期が終わるまで待ち、結果（失敗）をそのまま伝える", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let seen = 0;
  await page.route("**/api/memos", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    if (seen++ === 0) await gate;
    return route.fulfill({ status: 500, json: {} });
  });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // starts a sync that is held
  await expect.poll(() => seen).toBe(1);
  await drag(page, 200, 160, 0, 180);
  await expect(page.locator(".pull")).toContainText("更新中");
  await expect(page.getByText("更新した", { exact: true })).toHaveCount(0);
  release();
  await expect(page.locator(".pull")).toContainText("うまくいかなかった");
});

/** Touches at (x, y) and hands back the finger, so a test can look at the page mid-drag. */
async function finger(page: Page, x: number, y: number) {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  let at = y;
  return {
    async to(next: number) {
      const from = at;
      for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: from + ((next - from) * i) / 8 }] });
      at = next;
    },
    async up() {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await cdp.detach();
    },
  };
}
const top = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!.y;

for (const { name, path, api, head } of [
  { name: "ホーム", path: "/", api: "**/api/memos", head: ".home-head" },
  { name: "終わったもの", path: "/history", api: "**/api/history*", head: ".history-head" },
]) {
  test(`${name}：画面ごと指について下がり、更新中は下がったまま待ち、終わると戻る`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator(head)).toBeVisible();
    await page.waitForLoadState("networkidle");
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    await page.route(api, async (route) => {
      if (route.request().method() === "GET") await gate;
      return route.continue();
    });
    const rest = await top(page, head);
    const f = await finger(page, 200, 160);
    await f.to(220);
    const some = await top(page, head);
    expect(some).toBeGreaterThan(rest + 15);
    await expect(page.locator(".pull")).toHaveAttribute("data-phase", "pulling");
    await f.to(340);
    expect(await top(page, head)).toBeGreaterThan(some + 30);
    await expect(page.locator(".pull")).toHaveAttribute("data-phase", "ready");
    await f.up();

    await expect(page.locator(".pull")).toHaveAttribute("data-phase", "refreshing");
    await expect.poll(() => top(page, head)).toBe(rest + 56);
    await expect(page.locator(".pull-ring")).toBeInViewport();
    release();
    await expect.poll(() => top(page, head)).toBe(rest);
    await expect(page.locator(".pull")).toHaveAttribute("data-phase", "idle");
    // At rest there is no transform (sticky and fixed children depend on it).
    expect(await page.locator(".pull-page").evaluate((e) => getComputedStyle(e).transform)).toBe("none");
  });
}

test("ホーム：引っぱっても下の入力欄は動かない。離す前に戻せば取り直さない", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".composer")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const gets = countGets(page, "/api/memos");
  const composer = await top(page, ".composer");
  const rest = await top(page, ".home-head");
  const f = await finger(page, 200, 160);
  await f.to(340);
  expect(await top(page, ".composer")).toBe(composer);
  await f.to(165);
  await f.up();
  await expect.poll(() => top(page, ".home-head")).toBe(rest);
  await quiet(page);
  expect(gets.n).toBe(0);
});

test("ホーム：すぐ返事が来ても、印が一瞬で消えない", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await drag(page, 200, 160, 0, 180);
  await quiet(page); // 400ms later the answer is long in
  await expect(page.locator(".pull")).toHaveAttribute("data-phase", "refreshing");
  await expect(page.locator(".pull")).toHaveAttribute("data-phase", "idle");
});

test("ホーム：メモの行の上から引っぱっても、詳細は開かない", async ({ page }) => {
  await page.request.post("/api/memos", { data: { text: "牛乳を買う", source: "web", idempotencyKey: crypto.randomUUID() } });
  await settled(page);
  await page.goto("/");
  const box = (await page.locator("[data-memo-row]").filter({ hasText: "牛乳を買う" }).boundingBox())!;
  await page.waitForLoadState("networkidle");
  const gets = countGets(page, "/api/memos");
  await drag(page, 200, box.y + box.height / 2, 0, 180);
  await expect.poll(() => gets.n).toBe(1);
  await quiet(page);
  await expect(page.getByRole("dialog", { name: "メモの詳細" })).toHaveCount(0);
});

test("動きを減らす設定では、印を回さず「更新中」の文字で知らせる", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await drag(page, 200, 160, 0, 180);
  await expect(page.locator(".pull-text")).toBeVisible();
  await expect(page.locator(".pull-ring")).toBeHidden();
});
