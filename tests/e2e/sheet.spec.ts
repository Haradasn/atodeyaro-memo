import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { titleOf } from "./titles";

async function login(page: Page) {
  const res = await page.request.post("/api/login", { data: { password: "e2e-password-e2e-password" } });
  expect(res.ok()).toBe(true);
}

async function resetMemos(page: Page) {
  const { memos } = await (await page.request.get("/api/memos")).json();
  for (const m of memos) await page.request.patch(`/api/memos/${m.id}`, { data: { status: "dropped" } });
}

/** Creates the memos in order and waits until the fake organizer has finished all of them. */
async function seed(page: Page, texts: string[]) {
  for (const text of texts) {
    const res = await page.request.post("/api/memos", { data: { text, source: "web", idempotencyKey: crypto.randomUUID() } });
    expect(res.ok()).toBe(true);
  }
  await expect
    .poll(async () => ((await (await page.request.get("/api/memos")).json()).memos as { organizeStatus: string }[]).filter((m) => m.organizeStatus === "pending").length, {
      timeout: 20000,
    })
    .toBe(0);
}

const sheet = (page: Page) => page.getByRole("dialog", { name: "メモの詳細" });
const rowOf = (page: Page, raw: string) => page.locator("[data-memo-row]").filter({ hasText: raw });

/** Waits until the fake organizer has nothing running, so a late write from an earlier test cannot hit the reset. */
async function settled(page: Page) {
  await expect
    .poll(async () => ((await (await page.request.get("/api/memos")).json()).memos as { organizeStatus: string }[]).filter((m) => m.organizeStatus === "pending").length, {
      timeout: 20000,
    })
    .toBe(0);
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await settled(page);
  await resetMemos(page);
});

test("行をタップするとシートが開き原文が見える。Escape と外側タップで閉じ、行にフォーカスが戻る", async ({ page }) => {
  await seed(page, ["牛乳を買う"]);
  await page.goto("/");
  const main = rowOf(page, "牛乳を買う").locator(".row-main");
  await main.click();
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).locator("blockquote")).toHaveText("牛乳を買う");
  await expect(sheet(page).getByText(/^\d{1,2}\/\d{1,2}\([日月火水木金土]\) \d{1,2}:\d{2}$/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(main).toBeFocused();

  await main.click();
  await expect(sheet(page)).toBeVisible();
  await page.mouse.click(180, 20); // above the sheet: the backdrop
  await expect(sheet(page)).toHaveCount(0);
});

test("グリップを下にドラッグすると閉じる", async ({ page }) => {
  await seed(page, ["引っ張って閉じる"]);
  await page.goto("/");
  await rowOf(page, "引っ張って閉じる").locator(".row-main").click();
  await sheet(page).locator(".sheet").evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished))); // measure after the slide-up
  const grab = sheet(page).locator(".sheet-grab");
  const box = (await grab.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 60, { steps: 4 });
  await page.mouse.move(x, y + 200, { steps: 4 });
  await page.mouse.up();
  await expect(sheet(page)).toHaveCount(0);
});

test("タイトルを直すと一覧に反映され、再読み込み後も残る。Escape は編集だけ取り消す", async ({ page }) => {
  await seed(page, ["直したいメモ"]);
  await page.goto("/");
  await rowOf(page, "直したいメモ").locator(".row-main").click();
  const input = sheet(page).getByRole("textbox", { name: "タイトル" });
  await input.fill("書き換えた題");
  await input.press("Escape");
  await expect(sheet(page)).toBeVisible();
  await expect(input).toHaveValue(titleOf("直したいメモ"));
  await input.fill("書き換えた題");
  await input.press("Enter");
  await expect(page.locator("[data-memo-title]")).toHaveText("書き換えた題");
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator("[data-memo-title]")).toHaveText("書き換えた題");
});

test("「上げる」で順位が上がりピンが付く。「…」の「ピンを外す」で外れる", async ({ page }) => {
  await seed(page, ["先のメモ", "後のメモ"]);
  await page.goto("/");
  const rows = page.locator("[data-memo-row] [data-memo-title]");
  await expect(rows.first()).toHaveText(titleOf("先のメモ"));
  await rowOf(page, "後のメモ").locator(".row-main").click();
  await sheet(page).getByRole("button", { name: "そのほか" }).click();
  await expect(sheet(page).getByRole("menuitem", { name: "やらない" })).toBeVisible();
  await expect(sheet(page).getByRole("menuitem", { name: "ピンを外す" })).toHaveCount(0);
  await page.keyboard.press("Escape"); // closes the menu, not the sheet
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).getByRole("menu")).toHaveCount(0);
  await sheet(page).getByRole("button", { name: "上げる" }).click();
  await expect(sheet(page).getByRole("button", { name: "上げる" })).toBeDisabled();
  await expect(rows.first()).toHaveText(titleOf("後のメモ"));
  await expect(rowOf(page, "後のメモ").getByRole("img", { name: "ピン留め中" })).toBeVisible();
  await sheet(page).getByRole("button", { name: "そのほか" }).click();
  await sheet(page).getByRole("menuitem", { name: "ピンを外す" }).click();
  await expect(sheet(page).getByRole("menu")).toHaveCount(0);
  await expect(rowOf(page, "後のメモ").getByRole("img", { name: "ピン留め中" })).toHaveCount(0);
});

test("外側をタップすると「…」のメニューだけ閉じる", async ({ page }) => {
  await seed(page, ["メニューを閉じる"]);
  await page.goto("/");
  await rowOf(page, "メニューを閉じる").locator(".row-main").click();
  await sheet(page).getByRole("button", { name: "そのほか" }).click();
  await expect(sheet(page).getByRole("menu")).toBeVisible();
  await sheet(page).locator(".sheet-body").click({ position: { x: 5, y: 300 } });
  await expect(sheet(page).getByRole("menu")).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
});

const rowBtn = (page: Page, label: string) => sheet(page).getByRole("button", { name: new RegExp(`^${label}`) });

test("項目カードは同時に1つだけ開き、選ぶと保存して閉じる。締め切りは「なしにする」で戻る", async ({ page }) => {
  await seed(page, ["期限つきにする"]);
  await page.goto("/");
  await rowOf(page, "期限つきにする").locator(".row-main").click();
  await expect(sheet(page)).toContainText("今日メモした");
  await expect(rowBtn(page, "締め切り")).toContainText("なし");
  await expect(sheet(page).getByRole("button", { name: "なしにする" })).toHaveCount(0);

  await rowBtn(page, "締め切り").click();
  await expect(rowBtn(page, "締め切り")).toHaveAttribute("aria-expanded", "true");
  await expect(sheet(page).getByRole("button", { name: "なしにする" })).toHaveCount(0);
  await rowBtn(page, "作業量").click(); // opening another closes this one
  await expect(rowBtn(page, "締め切り")).toHaveAttribute("aria-expanded", "false");
  await expect(rowBtn(page, "作業量")).toHaveAttribute("aria-expanded", "true");
  await rowBtn(page, "作業量").click();
  await expect(rowBtn(page, "作業量")).toHaveAttribute("aria-expanded", "false");

  const day = await page.evaluate(() => {
    const d = new Date(Date.now() + 5 * 86_400_000);
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(d);
  });
  await rowBtn(page, "締め切り").click();
  await sheet(page).getByLabel("締め切りの日").fill(day);
  await expect(sheet(page)).toContainText("締め切りまで5日");
  await expect(rowOf(page, "期限つきにする")).toContainText("締め切りまで5日");
  await sheet(page).getByLabel("締め切りの日").blur(); // the row closes when the date field is left
  await expect(rowBtn(page, "締め切り")).toHaveAttribute("aria-expanded", "false");
  await expect(rowBtn(page, "締め切り")).toContainText(/\d{1,2}\/\d{1,2}\([日月火水木金土]\)/);

  await rowBtn(page, "作業量").click();
  await sheet(page).getByRole("button", { name: "30分", exact: true }).click();
  await expect(sheet(page)).toContainText("作業30分");
  await expect(rowBtn(page, "作業量")).toContainText("30分");
  await expect(rowBtn(page, "作業量")).toHaveAttribute("aria-expanded", "false");

  await rowBtn(page, "分類").click();
  await sheet(page).getByRole("button", { name: "仕事", exact: true }).click();
  await expect(rowBtn(page, "分類")).toContainText("仕事");
  await expect(rowBtn(page, "分類")).toHaveAttribute("aria-expanded", "false");
  await rowBtn(page, "分類").click();
  await expect(sheet(page).getByRole("button", { name: "仕事", exact: true })).toHaveAttribute("aria-pressed", "true");

  await rowBtn(page, "締め切り").click();
  await sheet(page).getByRole("button", { name: "なしにする" }).click();
  await expect(sheet(page)).toContainText("今日メモした");
  await expect(sheet(page)).not.toContainText("締め切りまで");
  await expect(rowBtn(page, "締め切り")).toContainText("なし");
});

test("手で直した項目には印が付き、「AIに任せる」で外れる。タイトルはフォーカス中だけ出る", async ({ page }) => {
  await seed(page, ["印を付ける"]);
  await page.goto("/");
  await rowOf(page, "印を付ける").locator(".row-main").click();
  const mark = sheet(page).getByRole("img", { name: "自分で決めた" });
  await expect(mark).toHaveCount(0);
  await rowBtn(page, "作業量").click();
  await sheet(page).getByRole("button", { name: "1時間", exact: true }).click();
  await expect(mark).toHaveCount(1);
  await rowBtn(page, "作業量").click();
  const release = sheet(page).getByRole("button", { name: "AIに任せる" });
  await expect(release).toBeVisible();
  const res = page.waitForResponse((r) => r.url().includes("/api/memos/") && r.request().method() === "PATCH");
  await release.click();
  expect((await res).request().postDataJSON()).toEqual({ release: ["effortMinutes"] });
  await expect(mark).toHaveCount(0);

  const input = sheet(page).getByRole("textbox", { name: "タイトル" });
  await input.fill("決めた題");
  await input.press("Enter");
  await expect(page.locator("[data-memo-title]")).toHaveText("決めた題");
  await expect(sheet(page).getByRole("button", { name: "AIに任せる" })).toHaveCount(0); // not focused
  await input.focus();
  await expect(sheet(page).getByRole("button", { name: "AIに任せる" })).toBeVisible();
  await input.blur();
  await expect(sheet(page).getByRole("button", { name: "AIに任せる" })).toHaveCount(0);

  await input.focus();
  const res2 = page.waitForResponse((r) => r.url().includes("/api/memos/") && r.request().method() === "PATCH");
  await sheet(page).getByRole("button", { name: "AIに任せる" }).click();
  expect((await res2).request().postDataJSON()).toEqual({ release: ["title"] });
});

test("締め切りの日付は変えるたびに保存し、行は日付欄を離れるまで開いたまま", async ({ page }) => {
  await seed(page, ["日付を直す"]);
  await page.goto("/");
  await rowOf(page, "日付を直す").locator(".row-main").click();
  const day = (n: number) =>
    page.evaluate((k) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date(Date.now() + k * 86_400_000)), n);
  await rowBtn(page, "締め切り").click();
  const date = sheet(page).getByLabel("締め切りの日");
  await date.fill(await day(3));
  await expect(sheet(page)).toContainText("締め切りまで3日");
  await date.fill(await day(6));
  await expect(sheet(page)).toContainText("締め切りまで6日");
  await expect(rowBtn(page, "締め切り")).toHaveAttribute("aria-expanded", "true");
  await expect(date).toBeVisible();
  await date.blur();
  await expect(rowBtn(page, "締め切り")).toHaveAttribute("aria-expanded", "false");
  const { memos } = await (await page.request.get("/api/memos")).json();
  expect(memos[0].deadline).toContain(await day(6));
});

test("「完了」で一覧から消え、「元に戻す」が出る。戻すと一覧に戻る", async ({ page }) => {
  await seed(page, ["終わらせる"]);
  await page.goto("/");
  await rowOf(page, "終わらせる").locator(".row-main").click();
  await sheet(page).getByRole("button", { name: "完了" }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.locator("[data-memo-row]")).toHaveCount(0);
  const undo = page.getByRole("button", { name: "元に戻す" });
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(rowOf(page, "終わらせる")).toHaveCount(1);
});

test("「やらない」も同じ経路で一覧から消える", async ({ page }) => {
  await seed(page, ["やらないメモ"]);
  await page.goto("/");
  await rowOf(page, "やらないメモ").locator(".row-main").click();
  await sheet(page).getByRole("button", { name: "そのほか" }).click();
  await sheet(page).getByRole("menuitem", { name: "やらない" }).click();
  await expect(page.locator("[data-memo-row]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "元に戻す" })).toBeVisible();
});

test("オフラインの編集は「つながってからもう一度」と出て元に戻る", async ({ page }) => {
  await seed(page, ["オフライン編集"]);
  await page.goto("/");
  await rowOf(page, "オフライン編集").locator(".row-main").click();
  await page.route("**/api/memos/*", (route) => route.abort());
  const input = sheet(page).getByRole("textbox", { name: "タイトル" });
  await input.fill("通らない題");
  await input.press("Enter");
  await expect(sheet(page).getByRole("alert")).toContainText("つながってからもう一度");
  await expect(input).toHaveValue(titleOf("オフライン編集"));
  await rowBtn(page, "作業量").click();
  await sheet(page).getByRole("button", { name: "3時間", exact: true }).click();
  await expect(sheet(page).getByRole("alert")).toContainText("つながってからもう一度");
  await expect(rowBtn(page, "作業量")).not.toContainText("3時間"); // the value did not change
});

test("タイトルを直している途中で外側をタップして閉じ、送れなかったらページに知らせる", async ({ page }) => {
  await seed(page, ["閉じながら編集"]);
  await page.goto("/");
  await rowOf(page, "閉じながら編集").locator(".row-main").click();
  // the failure comes after the sheet is gone
  await page.route("**/api/memos/*", async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.abort();
  });
  await sheet(page).getByRole("textbox", { name: "タイトル" }).fill("送れない題");
  await page.mouse.click(180, 20);
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.locator(".toast[role=alert]")).toContainText("つながってからもう一度");
  await expect(page.locator("[data-memo-title]")).toHaveText(titleOf("閉じながら編集"));
});

test("タイトルを直してすぐ作業量チップを1回タップすると、両方保存される", async ({ page }) => {
  await seed(page, ["続けて編集"]);
  await page.goto("/");
  await rowOf(page, "続けて編集").locator(".row-main").click();
  await sheet(page).getByRole("textbox", { name: "タイトル" }).fill("続けた題");
  await rowBtn(page, "作業量").click(); // the tap blurs the title first
  await sheet(page).getByRole("button", { name: "3時間", exact: true }).click();
  await expect(rowBtn(page, "作業量")).toContainText("3時間");
  await expect(page.locator("[data-memo-title]")).toHaveText("続けた題");
  const { memos } = await (await page.request.get("/api/memos")).json();
  expect(memos[0]).toMatchObject({ title: "続けた題", effortMinutes: 180 });
});

test("送信中に打ち足したタイトルは、返事が来ても消えない", async ({ page }) => {
  await seed(page, ["打ち足す"]);
  await page.goto("/");
  await rowOf(page, "打ち足す").locator(".row-main").click();
  await page.route("**/api/memos/*", async (route) => {
    await new Promise((r) => setTimeout(r, 600));
    await route.continue();
  });
  const input = sheet(page).getByRole("textbox", { name: "タイトル" });
  await input.fill("前半");
  await input.blur(); // sends 「前半」; the answer is 600ms away
  await input.focus();
  await input.pressSequentially("後半");
  await expect(page.locator("[data-memo-title]")).toHaveText("前半", { timeout: 5000 });
  await expect(input).toHaveValue("前半後半");
});
