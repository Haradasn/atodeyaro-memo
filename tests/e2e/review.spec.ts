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

async function seed(page: Page, text: string) {
  const res = await page.request.post("/api/memos", { data: { text, source: "web", idempotencyKey: crypto.randomUUID() } });
  expect(res.ok()).toBe(true);
  return (await res.json()).memo.id as string;
}

/** Waits until the fake organizer has finished every open memo. */
async function organized(page: Page) {
  await expect
    .poll(async () => {
      const { memos } = await (await page.request.get("/api/memos")).json();
      return memos.every((m: { organizeStatus: string }) => m.organizeStatus === "done");
    }, { timeout: 15000 })
    .toBe(true);
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await resetMemos(page);
});

test("質問に候補で答え、明日の3つを並べ替えて、おしまいまで進む", async ({ page }) => {
  await seed(page, "牛乳を買う");
  await seed(page, "歯医者に電話");
  const id = await seed(page, "例の資料を送る");
  await organized(page);

  await page.goto("/review");
  await expect(page.getByText("今日もおつかれ。少しだけ確認させて")).toBeVisible();
  await expect(page.getByRole("heading", { name: "「例の資料を送る」の「例の」って、どれのこと？" })).toBeVisible();
  // the fake candidate source offers the two newest other titles
  const choice = page.getByRole("button", { name: "歯医者に電話（整理済み）" });
  await expect(choice).toBeVisible();
  await choice.click();

  await expect(page.getByRole("heading", { name: "明日の3つ" })).toBeVisible();
  const rows = page.locator("[data-review-top]");
  await expect(rows).toHaveCount(3);
  const first = await rows.nth(0).locator(".review-top-title").textContent();
  const second = await rows.nth(1).locator(".review-top-title").textContent();
  await page.getByRole("button", { name: `${second}を上げる` }).click();
  await expect(rows.nth(0).locator(".review-top-title")).toHaveText(second!);
  await expect(rows.nth(1).locator(".review-top-title")).toHaveText(first!);
  await page.getByRole("button", { name: "これでOK" }).click();

  await expect(page.getByRole("heading", { name: "おしまい。おやすみ" })).toBeVisible();

  // the answer re-organized the memo: no longer ambiguous, new title
  await expect
    .poll(async () => {
      const { memos } = await (await page.request.get("/api/memos")).json();
      const m = memos.find((x: { id: string }) => x.id === id);
      return [m.title, m.ambiguousTerms.length];
    }, { timeout: 15000 })
    .toEqual(["歯医者に電話（整理済み）（回答済み）", 0]);
});

test("質問は手で書いても答えられ、スキップもできる", async ({ page }) => {
  await seed(page, "例の件を片づける");
  await seed(page, "例のあれを返す");
  await organized(page);
  await page.goto("/review");
  await expect(page.getByText("質問 1/2").first()).toBeVisible();
  await page.getByRole("button", { name: "スキップ" }).click();
  await expect(page.getByText("質問 2/2").first()).toBeVisible();
  await page.getByLabel("ちがえば、ここに書く").fill("図書館の本");
  await page.getByRole("button", { name: "これで答える" }).click();
  await expect(page.getByRole("heading", { name: "明日の3つ" })).toBeVisible();
});

test("質問がなければ明日の3つから始まる。メモが無ければそう言う", async ({ page }) => {
  await page.goto("/review");
  await expect(page.getByText("今日もおつかれ。明日の分だけ見ておこう")).toBeVisible();
  await expect(page.getByText("明日の分は何もない")).toBeVisible();
  await page.getByRole("button", { name: "これでOK" }).click();
  await page.getByRole("link", { name: "ホームへ" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("メニューから夜の総括を開ける", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "メニュー" }).click();
  await page.getByRole("menuitem", { name: "夜の総括" }).click();
  await expect(page).toHaveURL(/\/review$/);
});
