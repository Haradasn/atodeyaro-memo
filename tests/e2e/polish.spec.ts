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

async function addMemo(page: Page, text: string) {
  const res = await page.request.post("/api/memos", {
    data: { text, source: "web", idempotencyKey: crypto.randomUUID() },
  });
  expect(res.ok()).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await resetMemos(page);
});

test("「…」メニューは 夜の総括 → 終わったもの → 区切り線 → 設定 の順（通知・Face ID・ログアウトは設定へ移った）", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "メニュー" }).click();
  const items = page.getByRole("menuitem");
  await expect(items).toHaveText(["夜の総括", "終わったもの", "設定"]);
  await expect(items.first()).toHaveAttribute("href", "/review");
  await expect(items.nth(1)).toHaveAttribute("href", "/history");
  await expect(items.nth(2)).toHaveAttribute("href", "/settings");
  const sep = page.getByRole("menu").getByRole("separator");
  await expect(sep).toHaveCount(1);
  // the divider sits between 終わったもの and 設定
  const y = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())!.y;
  expect(await y(items.nth(1))).toBeLessThan(await y(sep));
  expect(await y(sep)).toBeLessThan(await y(items.nth(2)));
});

test("空の状態は2行（いまは何もない／思いついたら下にどうぞ）", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("いまは何もない")).toBeVisible();
  await expect(page.getByText("思いついたら下にどうぞ")).toBeVisible();
});

test("やらない：シートのボタンと、取り下げ後のトースト", async ({ page }) => {
  await addMemo(page, "取り下げる");
  await page.goto("/");
  await page.locator("[data-memo-row]", { hasText: "取り下げる" }).locator(".row-main").click();
  await page.getByRole("dialog").getByRole("button", { name: "そのほか" }).click();
  await page.getByRole("dialog").getByRole("menuitem", { name: "やらない" }).click();
  await expect(page.getByRole("status").filter({ hasText: "やらないことにした" })).toBeVisible();
  await expect(page.getByText("やめ")).toHaveCount(0);
});

test("完了のあと、最初の3回だけ「終わったものから戻せる」が出る", async ({ page }) => {
  for (const t of ["一", "二", "三", "四"]) await addMemo(page, t);
  await page.goto("/");
  const hint = page.getByText("終わったものから戻せる");
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "完了" }).first().click();
    await expect(page.locator("[data-memo-row]")).toHaveCount(3 - i); // the row has left (animation done)
    await expect(hint).toBeVisible();
  }
  await page.getByRole("button", { name: "完了" }).first().click();
  await expect(page.locator("[data-memo-row]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "元に戻す" })).toBeVisible();
  await expect(hint).toHaveCount(0);
});

test("localStorage が使えなくても完了できる", async ({ page }) => {
  await addMemo(page, "ストレージ不可");
  await page.addInitScript(() => {
    const orig = Storage.prototype.getItem;
    Storage.prototype.getItem = function (k: string) {
      if (k === "atodeyaro:hint:history:v1") throw new Error("denied");
      return orig.call(this, k);
    };
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === "atodeyaro:hint:history:v1") throw new Error("denied");
      return set.call(this, k, v);
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "完了" }).first().click();
  await expect(page.getByText("ストレージ不可")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "元に戻す" })).toBeVisible();
});

test("完了の丸は塗られてチェックが上に描かれ、完了はすぐ送信待ちに入る", async ({ page }) => {
  await addMemo(page, "動き");
  await page.goto("/");
  const row = page.locator("[data-memo-row]", { hasText: "動き" });
  await row.getByRole("button", { name: "完了" }).click();
  await expect(row.locator(".row-circle-done")).toHaveCount(1);
  // the row is still drawn while the check animates, but the undo toast (and so the queued op) is already there
  await expect(page.getByRole("button", { name: "元に戻す" })).toBeVisible();
  // the check sits above the green fill (pointer-events is switched on only so the hit test can see it)
  const top = await row.locator(".row-circle").evaluate((btn) => {
    const svg = btn.querySelector(".row-check") as SVGElement;
    svg.style.pointerEvents = "auto";
    const r = btn.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit?.closest(".row-check") !== null;
  });
  expect(top).toBe(true);
  await expect(page.getByText("動き")).toHaveCount(0);
});

test("動きを減らす設定では丸は塗られず、すぐ消える", async ({ page }) => {
  await addMemo(page, "静か");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const w = window as unknown as { __filled: boolean };
    w.__filled = false;
    new MutationObserver(() => {
      if (document.querySelector(".row-circle-done")) w.__filled = true;
    }).observe(document, { childList: true, subtree: true, attributes: true });
  });
  await page.goto("/");
  await page.locator("[data-memo-row]", { hasText: "静か" }).getByRole("button", { name: "完了" }).click();
  await expect(page.getByRole("button", { name: "元に戻す" })).toBeVisible();
  await expect(page.getByText("静か")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __filled: boolean }).__filled)).toBe(false);
});

test("丸をタップした直後の左スワイプは無視され、状態の送信は完了の1回だけ", async ({ page }) => {
  await addMemo(page, "二重");
  const sent: string[] = [];
  await page.route("**/api/memos/*", (route) => {
    if (route.request().method() === "PATCH") sent.push(route.request().postData() ?? "");
    return route.continue();
  });
  await page.goto("/");
  const row = page.locator("[data-memo-row]", { hasText: "二重" });
  await row.getByRole("button", { name: "完了" }).click();
  await row.locator(".row-body").evaluate((el) => {
    const mk = (type: string, x: number) =>
      el.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: type === "touchend" ? [] : [new Touch({ identifier: 1, target: el, clientX: x, clientY: 50 })],
          changedTouches: [new Touch({ identifier: 1, target: el, clientX: x, clientY: 50 })],
        }),
      );
    mk("touchstart", 300);
    mk("touchmove", 170);
    mk("touchmove", 40);
    mk("touchend", 40);
  });
  await expect(page.getByText("二重")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "完了" })).toBeVisible();
  await page.waitForTimeout(500);
  expect(sent).toEqual(['{"status":"done"}']);
});

test("丸タップ → すぐ元に戻す → すぐもう一度タップ：完了・戻す・完了の順に送られ、最後は完了", async ({ page }) => {
  await addMemo(page, "往復");
  const sent: string[] = [];
  await page.route("**/api/memos/*", (route) => {
    if (route.request().method() === "PATCH") sent.push(route.request().postData() ?? "");
    return route.continue();
  });
  await page.goto("/");
  const row = page.locator("[data-memo-row]", { hasText: "往復" });
  await row.getByRole("button", { name: "完了" }).click();
  await page.getByRole("button", { name: "元に戻す" }).click();
  await row.getByRole("button", { name: "完了" }).click();
  await expect(page.getByText("往復")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "完了" })).toBeVisible();
  await expect.poll(() => sent.length).toBe(3);
  expect(sent).toEqual(['{"status":"done"}', '{"status":"open"}', '{"status":"done"}']);
});

test("ダークでも派生トークンが効く（背景・文字・--text-sub が変わる）", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const vals = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const sub = document.createElement("p");
    sub.style.color = "var(--text-sub)";
    sub.style.backgroundColor = "var(--surface)";
    document.body.append(sub);
    const s = getComputedStyle(sub);
    return { bg: getComputedStyle(document.body).backgroundColor, sub: s.color, surface: s.backgroundColor, line: cs.getPropertyValue("--line").trim() };
  });
  // --bg #141917, --text #e6ebe7: surface = 6% text, text-sub = 70% text, line = 15% text (alpha)
  expect(vals.bg).toBe("rgb(20, 25, 23)");
  const rgb = (c: string) => {
    const n = c.match(/[\d.]+/g)!.map(Number).slice(0, 3);
    return c.startsWith("color(") ? n.map((v) => v * 255) : n; // Chromium reports color-mix as color(srgb 0..1)
  };
  const near = (got: string, want: number[]) => rgb(got).forEach((v, i) => expect(Math.abs(v - want[i])).toBeLessThan(1.5));
  near(vals.surface, [33, 38, 35]);
  near(vals.sub, [167, 172, 169]);
  expect(vals.line).toMatch(/^color-mix/);
});

test("manifest：名前・maskable、title", async ({ page }) => {
  const m = await (await page.request.get("/manifest.webmanifest")).json();
  expect(m.name).toBe("あとでやろメモ");
  expect(m.short_name).toBe("あとでやろメモ");
  expect(m.icons).toEqual(
    expect.arrayContaining([expect.objectContaining({ purpose: "maskable", sizes: "512x512" })]),
  );
  await page.goto("/");
  await expect(page).toHaveTitle("あとでやろメモ");
});
