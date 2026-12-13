import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { titleOf } from "./titles";

async function login(page: Page) {
  const res = await page.request.post("/api/login", { data: { password: "e2e-password-e2e-password" } });
  expect(res.ok()).toBe(true);
}

/** Starts every test from an empty list (the in-process DB is shared across tests). */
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

test("空の一覧では『いまは何もない』", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("いまは何もない")).toBeVisible();
  await expect(page.getByText("今日の3つ")).toHaveCount(0);
});

test("ログイン後、入力したメモが一覧の末尾に出て『メモった』が出る", async ({ page }) => {
  await addMemo(page, "先にあるメモ");
  await page.goto("/");
  await expect(page.getByText("先にあるメモ")).toBeVisible();

  await page.getByPlaceholder("メモする…").fill("電球を買う");
  await page.getByPlaceholder("メモする…").press("Enter");

  await expect(page.getByRole("status").filter({ hasText: "メモった" })).toBeVisible();
  await expect(page.getByPlaceholder("メモする…")).toHaveValue("");
  const titles = await page.locator("[data-memo-title]").allTextContents();
  expect(titles).toHaveLength(2);
  expect(titles[0]).toMatch(titleOf("先にあるメモ"));
  expect(titles[1]).toMatch(titleOf("電球を買う"));
  await expect(page.getByRole("status").filter({ hasText: "メモった" })).toHaveCount(0, { timeout: 4000 });
});

test("3件あると上位3件が『今日の3つ』に番号付きで並ぶ", async ({ page }) => {
  for (const t of ["一", "二", "三", "四"]) await addMemo(page, t);
  await page.goto("/");
  const top = page.getByRole("region", { name: "今日の3つ" });
  await expect(top).toBeVisible();
  await expect(top.getByRole("listitem")).toHaveText([/^①「?一」?(整理中|（整理済み）今日メモした・作業30分)?$/, /^②「?二」?(整理中|（整理済み）今日メモした・作業30分)?$/, /^③「?三」?(整理中|（整理済み）今日メモした・作業30分)?$/]);
  await expect(page.getByText("四")).toBeVisible();
  await expect(page.getByText("残り4")).toBeVisible();
  await expect(page.getByText(/^\d{1,2}\/\d{1,2}\([日月火水木金土]\)$/)).toBeVisible();
});

test("完了 → 一覧から消え、『元に戻す』で戻る", async ({ page }) => {
  await addMemo(page, "歯医者を予約する");
  await addMemo(page, "田中さんに返信");
  await page.goto("/");
  await page.getByRole("button", { name: "完了" }).first().click();
  await expect(page.getByText("歯医者を予約する")).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す" }).click();
  const titles = page.locator("[data-memo-title]");
  await expect(titles).toHaveText(["歯医者を予約する", "田中さんに返信"].map(titleOf));
  // the undo is persisted
  await page.reload();
  await expect(titles).toHaveText(["歯医者を予約する", "田中さんに返信"].map(titleOf));
});

test("右スワイプで完了、左スワイプでやらない（端20px内は受け付けない）", async ({ page }) => {
  await addMemo(page, "右へ");
  await addMemo(page, "左へ");
  await addMemo(page, "端から");
  await page.goto("/");
  const swipe = (title: string, from: number, to: number) =>
    page.locator("[data-memo-row]", { hasText: title }).locator(".row-body").evaluate(
      (el, [a, b]) => {
        const mk = (type: string, x: number) =>
          el.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              cancelable: true,
              touches: type === "touchend" ? [] : [new Touch({ identifier: 1, target: el, clientX: x, clientY: 50 })],
              changedTouches: [new Touch({ identifier: 1, target: el, clientX: x, clientY: 50 })],
            }),
          );
        mk("touchstart", a);
        mk("touchmove", (a + b) / 2);
        mk("touchmove", b);
        mk("touchend", b);
      },
      [from, to],
    );
  await swipe("端から", 5, 300);
  await expect(page.getByText("端から")).toBeVisible();
  await swipe("右へ", 40, 300);
  await expect(page.getByText("右へ")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "元に戻す" })).toBeVisible();
  await swipe("左へ", 300, 40);
  await expect(page.getByText("左へ")).toHaveCount(0);
});

test("ホームにスピナー（role=progressbar）が一度も出ない", async ({ page }) => {
  await addMemo(page, "メモ");
  await page.addInitScript(() => {
    (window as unknown as { __seen: boolean }).__seen = false;
    new MutationObserver(() => {
      if (document.querySelector('[role="progressbar"]')) (window as unknown as { __seen: boolean }).__seen = true;
    }).observe(document, { childList: true, subtree: true, attributes: true });
  });
  await page.goto("/");
  await expect(page.locator("[data-memo-title]").first()).toHaveText(titleOf("メモ"));
  expect(await page.evaluate(() => (window as unknown as { __seen: boolean }).__seen)).toBe(false);
  await expect(page.locator('[role="progressbar"]')).toHaveCount(0);
});

test("最初の読み込みに失敗しても『いまは何もない』は出ず、通知は消え、復帰すると読み込む", async ({ page }) => {
  await addMemo(page, "復帰後に出る");
  let fail = true;
  await page.route("**/api/memos", (route) =>
    fail && route.request().method() === "GET" ? route.fulfill({ status: 500, body: "{}" }) : route.continue(),
  );
  await page.goto("/");
  await expect(page.getByRole("alert").filter({ hasText: "うまくいかなかった" })).toBeVisible();
  await expect(page.getByText("いまは何もない")).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: "うまくいかなかった" })).toHaveCount(0, { timeout: 7000 });
  await expect(page.getByText("いまは何もない")).toHaveCount(0);
  fail = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText("復帰後に出る")).toBeVisible();
});

test("入力欄は4000字まで。400が返ったら長すぎる旨のメッセージを出す", async ({ page }) => {
  await page.goto("/");
  const input = page.getByPlaceholder("メモする…");
  await expect(input).toHaveAttribute("maxlength", "4000");
  await page.route("**/api/memos", (route) =>
    route.request().method() === "POST" ? route.fulfill({ status: 400, body: '{"error":"bad"}' }) : route.continue(),
  );
  await input.fill("あ");
  await page.getByRole("button", { name: "送信" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "長すぎて送れない" })).toBeVisible();
});

test("POSTが返らないときは約8秒で端末の待ち行列に回り、キーは同じ", async ({ page }) => {
  await page.goto("/");
  await page.route("**/api/memos", (route) => (route.request().method() === "POST" ? new Promise(() => {}) : route.continue()));
  await page.getByPlaceholder("メモする…").fill("返事が来ないメモ");
  await page.getByRole("button", { name: "送信" }).click();
  await expect(page.getByText("メモった。つながったら送る")).toBeVisible({ timeout: 15000 });
  const queued = await page.evaluate(() => localStorage.getItem("atodeyaro:outbox:v1"));
  expect(queued).toContain("返事が来ない");
  expect(queued).toContain("idempotencyKey");
});

test("端末にコピーがあるとき、オフラインで開いても失敗の通知は出ない", async ({ page }) => {
  await addMemo(page, "コピーあり");
  await page.goto("/");
  await expect(page.getByText("コピーあり")).toBeVisible();
  await page.route("**/api/**", (route) => route.abort());
  await page.reload();
  await expect(page.getByText("コピーあり")).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await page.getByText("うまくいかなかった").count()).toBe(0); // no retry: the notice would time out by itself
});
