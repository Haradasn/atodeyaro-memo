import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

const LONG = "来週の定例までに新しい見積もりの前提条件を営業と開発の両方に確認してから、資料の三章を書き直して部長に送り、返事が来たら先方との打ち合わせの日程を決める";

const sheet = (page: Page) => page.getByRole("dialog", { name: "メモの詳細" });
const lines = (l: Locator) => l.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
const cut = (l: Locator) => l.evaluate((el) => el.scrollHeight > el.clientHeight + 1);

/** One memo whose title is LONG (set by hand, so the fake organizer leaves it alone). */
async function seedLong(page: Page) {
  const res = await page.request.post("/api/memos", { data: { text: "長い題のメモ", source: "web", idempotencyKey: crypto.randomUUID() } });
  const id = (await res.json()).memo.id as string;
  expect((await page.request.patch(`/api/memos/${id}`, { data: { title: LONG } })).ok()).toBe(true);
  return id;
}

test.beforeEach(async ({ page }) => {
  expect((await page.request.post("/api/login", { data: { password: "e2e-password-e2e-password" } })).ok()).toBe(true);
  const { memos } = await (await page.request.get("/api/memos")).json();
  for (const m of memos) await page.request.patch(`/api/memos/${m.id}`, { data: { status: "dropped" } });
});

test("長いタイトルは一覧で2行まで。タップするとシートで全文が見える", async ({ page }) => {
  await seedLong(page);
  await page.goto("/");
  const title = page.locator("[data-memo-title]").filter({ hasText: LONG });
  await expect(title).toBeVisible();
  expect(await lines(title)).toBe(2);
  expect(await cut(title)).toBe(true);
  await title.click();
  const field = sheet(page).getByRole("textbox", { name: "タイトル" });
  await expect(field).toHaveValue(LONG);
  expect(await cut(field)).toBe(false);
});

test("履歴でも2行まで。タップすると全文に開く", async ({ page }) => {
  const id = await seedLong(page);
  await page.request.patch(`/api/memos/${id}`, { data: { status: "done" } });
  await page.goto("/history");
  const title = page.locator(".hrow-title").filter({ hasText: LONG }).first();
  await expect(title).toBeVisible();
  expect(await lines(title)).toBe(2);
  expect(await cut(title)).toBe(true);
  await title.click();
  await expect.poll(() => cut(title)).toBe(false);
});

test("メモの入力欄は残り文字数を出し、超えても切らずに送信を止める", async ({ page }) => {
  await page.goto("/");
  const input = page.getByPlaceholder("メモする…");
  const send = page.getByRole("button", { name: "送信" });
  await expect(page.getByText(/^残り/)).toHaveCount(0);
  await input.fill("牛乳");
  await expect(page.getByText("残り9,998文字")).toBeVisible();
  await input.fill("あ".repeat(10003));
  await expect(input).toHaveValue("あ".repeat(10003));
  await expect(page.getByText("3文字オーバー")).toBeVisible();
  await expect(send).toBeDisabled();
  await input.fill("あ".repeat(10000));
  await expect(page.getByText("残り0文字")).toBeVisible();
  await expect(send).toBeEnabled();
});

test("タイトルは200字を超えても切らず、保存せずに書きかけを残す", async ({ page }) => {
  const id = await seedLong(page);
  await page.goto("/");
  await page.locator("[data-memo-title]").filter({ hasText: LONG }).click();
  const field = sheet(page).getByRole("textbox", { name: "タイトル" });
  await field.fill("あ".repeat(201));
  await expect(sheet(page).getByText("1文字オーバー")).toBeVisible();
  await field.blur();
  await expect(field).toHaveValue("あ".repeat(201));
  await expect(sheet(page).getByText("1文字オーバー")).toBeVisible();
  await field.fill("短い題");
  await field.press("Enter");
  await expect.poll(async () => (await (await page.request.get(`/api/memos/${id}`)).json()).memo.title).toBe("短い題");
});
