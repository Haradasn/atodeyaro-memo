import { expect, test } from "@playwright/test";

const PASSWORD = "e2e-password-e2e-password";

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await page.evaluate(() => sessionStorage.clear());
  // Chromium has WebAuthn, so the password form starts folded behind this button.
  await page.getByRole("button", { name: "パスワードで入る" }).click();
});

test("アプリ名とひとことが見え、隠しユーザー名とパスワード欄が正しい属性を持つ", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "あとでやろメモ" })).toBeVisible();
  await expect(page.getByText("思いついたら言うだけ。順番は考えとく")).toBeVisible();
  await expect(page.getByText("自分専用")).toBeVisible();
  const user = page.locator('input[name="username"]');
  await expect(user).toHaveAttribute("autocomplete", "username");
  await expect(user).toHaveValue("me");
  await expect(page.getByLabel("パスワード", { exact: true })).toHaveAttribute("autocomplete", "current-password webauthn");
});

test("表示／隠すでパスワードの見え方が切り替わる", async ({ page }) => {
  const field = page.getByLabel("パスワード", { exact: true });
  await field.fill("secret-word");
  await expect(field).toHaveAttribute("type", "password");
  const toggle = page.getByRole("button", { name: "パスワードを表示" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(field).toHaveAttribute("type", "text");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toHaveText("隠す");
  await toggle.click();
  await expect(field).toHaveAttribute("type", "password");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});

test("401：「パスワードがちがう」と出て、内容が選択され、欄にフォーカスが戻る", async ({ page }) => {
  const field = page.getByLabel("パスワード", { exact: true });
  await field.fill("wrong-password");
  await page.getByRole("button", { name: "入る", exact: true }).click();
  await expect(page.locator(".login-msg")).toHaveText("パスワードがちがう");
  await expect(field).toBeFocused();
  const sel = await field.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd, el.value.length]);
  expect(sel).toEqual([0, 14, 14]);
});

test("429：Retry-After 3 で「あと3秒」から数え、0で押せるようになる", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/login", async (route) => {
    calls++;
    if (calls === 1) await route.fulfill({ status: 429, headers: { "Retry-After": "3" }, body: "" });
    else await route.continue();
  });
  const field = page.getByLabel("パスワード", { exact: true });
  await field.fill(PASSWORD);
  await page.getByRole("button", { name: "入る", exact: true }).click();
  const button = page.locator(".login-btn[type=submit]");
  await expect(button).toHaveText("あと3秒");
  await expect(button).toBeDisabled();
  await expect(field).toBeDisabled();
  await expect(page.locator(".login-msg")).toHaveText("何度かまちがえた。少し待ってからもう一度");
  await expect(button).toHaveText("入る", { timeout: 6000 });
  await expect(button).toBeEnabled();
  await expect(field).toBeEnabled();
  await expect(field).toBeFocused();
});

test("429：数え終わっても数え中も、ボタンの高さは変わらない", async ({ page }) => {
  const button = page.locator(".login-btn[type=submit]");
  const before = (await button.boundingBox())!.height;
  await page.route("**/api/login", (route) => route.fulfill({ status: 429, headers: { "Retry-After": "2" }, body: "" }));
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "入る", exact: true }).click();
  await expect(button).toHaveText(/^あと\d+秒$/);
  expect((await button.boundingBox())!.height).toBe(before);
});

test("429：リロードしてもカウントダウンが続く", async ({ page }) => {
  await page.route("**/api/login", (route) => route.fulfill({ status: 429, headers: { "Retry-After": "30" }, body: "" }));
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "入る", exact: true }).click();
  await expect(page.locator(".login-btn[type=submit]")).toHaveText(/^あと\d+秒$/);
  await page.unroute("**/api/login");
  await page.reload();
  await expect(page.locator(".login-btn[type=submit]")).toHaveText(/^あと\d+秒$/);
  await expect(page.locator(".login-btn[type=submit]")).toBeDisabled();
});

test("通信できないと「つながってない。電波を確認して」", async ({ page }) => {
  await page.route("**/api/login", (route) => route.abort("connectionfailed"));
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "入る", exact: true }).click();
  await expect(page.locator(".login-msg")).toHaveText("つながってない。電波を確認して");
  await expect(page.getByRole("button", { name: "入る", exact: true })).toBeEnabled();
});

test("サーバーが500だと「うまくいかなかった。もう一度やってみて」", async ({ page }) => {
  await page.route("**/api/login", (route) => route.fulfill({ status: 500, body: "" }));
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "入る", exact: true }).click();
  await expect(page.locator(".login-msg")).toHaveText("うまくいかなかった。もう一度やってみて");
});

test("成功するとホームへ移る", async ({ page }) => {
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "入る", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("メニュー")).toBeVisible();
});

test("PC幅でも列は360pxの幅を保つ", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const box = await page.locator(".login-field").boundingBox();
  expect(Math.round(box!.width)).toBe(360);
});
