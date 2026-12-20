import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

async function login(page: Page) {
  const res = await page.request.post("/api/login", { data: { password: "e2e-password-e2e-password" } });
  expect(res.ok()).toBe(true);
}

type Row = { id: string; rawText: string; organizeStatus: string };
const list = async (page: Page) => ((await (await page.request.get("/api/memos")).json()).memos as Row[]);

async function settled(page: Page) {
  await expect.poll(async () => (await list(page)).filter((m) => m.organizeStatus === "pending").length, { timeout: 20000 }).toBe(0);
}

async function resetMemos(page: Page) {
  for (const m of await list(page)) await page.request.patch(`/api/memos/${m.id}`, { data: { status: "dropped" } });
}

/** Creates one memo, waits for the fake organizer to finish with it, and returns its id. */
async function seed(page: Page, text: string): Promise<string> {
  const res = await page.request.post("/api/memos", { data: { text, source: "web", idempotencyKey: crypto.randomUUID() } });
  expect(res.ok()).toBe(true);
  await settled(page);
  return (await list(page)).find((m) => m.rawText === text)!.id;
}

/** Puts notes in through the API and waits until nothing is left to organize. */
async function addNotes(page: Page, id: string, texts: string[]) {
  for (const text of texts) {
    const res = await page.request.post(`/api/memos/${id}/notes`, { data: { text, idempotencyKey: crypto.randomUUID() } });
    expect(res.ok()).toBe(true);
    await expect
      .poll(async () => (await (await page.request.get(`/api/memos/${id}`)).json()).memo.reorganizing, { timeout: 20000 })
      .toBe(false);
  }
}

const sheet = (page: Page) => page.getByRole("dialog", { name: "メモの詳細" });
const rowOf = (page: Page, raw: string) => page.locator("[data-memo-row]").filter({ hasText: raw });
const input = (page: Page) => sheet(page).getByRole("textbox", { name: "付け足す・言い直す" });
const stateLine = (page: Page) => sheet(page).locator("[data-note-state]");
const openSheet = async (page: Page, raw: string) => {
  await page.goto("/");
  await rowOf(page, raw).locator(".row-main").click();
  await expect(sheet(page)).toBeVisible();
};

const memoUrl = (id: string) => new RegExp(`/api/memos/${id}$`);

/** Answers GET /api/memos/:id with what `make` returns from the real answer (call number starts at 1). */
async function stubGet(page: Page, id: string, make: (json: { memo: Record<string, unknown>; notes: unknown[] }, n: number) => unknown) {
  let n = 0;
  await page.route(memoUrl(id), async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const real = await route.fetch();
    await route.fulfill({ response: real, json: make(await real.json(), ++n) });
  });
}

/** Makes the memo list say this about one memo (what the sheet is opened with). */
async function stubList(page: Page, id: string, extra: Record<string, unknown>) {
  await page.route(/\/api\/memos(\?.*)?$/, async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const real = await route.fetch();
    const json = await real.json();
    await route.fulfill({ response: real, json: { ...json, memos: json.memos.map((m: { id: string }) => (m.id === id ? { ...m, ...extra } : m)) } });
  });
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await settled(page);
  await resetMemos(page);
});

test("付け足すと仮表示→整理し直してる…→整理し直した。変わった値が光り、一覧の題も変わる", async ({ page }) => {
  const id = await seed(page, "歯医者を予約する");
  await stubGet(page, id, (json, n) => ({
    ...json,
    memo: n === 1 ? { ...json.memo, reorganizing: true } : { ...json.memo, reorganizing: false, title: "歯医者の予約を取る" },
  }));
  await page.route(`**/api/memos/${id}/notes`, async (route) => {
    await new Promise((r) => setTimeout(r, 600)); // keep the sending state visible
    await route.continue();
  });
  await openSheet(page, "歯医者を予約する");
  await expect(stateLine(page)).toHaveAttribute("aria-live", "polite");
  await expect(input(page)).not.toHaveAttribute("enterkeyhint"); // Enter is a newline: the default return key
  await expect(input(page)).toHaveAttribute("placeholder", "付け足す・言い直す…");
  await expect(sheet(page).getByRole("button", { name: "送る" })).toHaveCount(0); // only with text
  await input(page).fill("x");
  expect((await sheet(page).getByRole("button", { name: "送る" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await input(page).fill("");

  await input(page).fill("来週の水曜に変える");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  const provisional = sheet(page).locator("[data-note]").filter({ hasText: "来週の水曜に変える" });
  await expect(provisional).toBeVisible();
  await expect(provisional).toHaveCSS("opacity", "0.6");
  await expect(input(page)).toHaveValue("");
  await expect(input(page)).not.toBeFocused(); // the keyboard is down once it is saved
  await expect(provisional).toContainText("付け足し");
  await expect(provisional).toHaveCSS("opacity", "1"); // saved

  await expect(stateLine(page)).toHaveText("整理し直してる…");
  await expect(stateLine(page)).toHaveText("整理し直した", { timeout: 10000 });
  await expect(sheet(page).getByRole("textbox", { name: "タイトル" })).toHaveValue("歯医者の予約を取る");
  await expect(sheet(page).getByRole("textbox", { name: "タイトル" })).toHaveAttribute("data-flash", "true");
  await expect(page.locator("[data-memo-title]")).toHaveText("歯医者の予約を取る");
  await expect(sheet(page).getByRole("textbox", { name: "タイトル" })).not.toHaveAttribute("data-flash", "true", { timeout: 4000 });
});

test("整理し直してる間はAIが変えうる値が50%になる", async ({ page }) => {
  const id = await seed(page, "薄くなる確認");
  await stubGet(page, id, (json, n) => ({ ...json, memo: { ...json.memo, reorganizing: n < 3 } }));
  await openSheet(page, "薄くなる確認");
  await input(page).fill("足す");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toHaveText("整理し直してる…");
  await expect(sheet(page).getByRole("textbox", { name: "タイトル" })).toHaveCSS("opacity", "0.5");
  await expect(stateLine(page)).toHaveText("メモに足した。内容はそのまま", { timeout: 10000 });
  await expect(sheet(page).getByRole("textbox", { name: "タイトル" })).toHaveCSS("opacity", "1");
});

test("何も変わらなければ「メモに足した。内容はそのまま」（本物のサーバーでも）", async ({ page }) => {
  await seed(page, "そのままのメモ");
  await openSheet(page, "そのままのメモ");
  await input(page).fill("ついでの一言");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toHaveText("メモに足した。内容はそのまま", { timeout: 15000 });
  await expect(sheet(page).locator("[data-note]").filter({ hasText: "ついでの一言" })).toHaveCSS("opacity", "1");
  await expect(stateLine(page)).toHaveText("", { timeout: 6000 }); // gone after a few seconds
});

test("手で決めた項目は残ったと知らせ、「AIに任せる」で外せる", async ({ page }) => {
  const id = await seed(page, "締め切りを自分で決めた");
  await page.request.patch(`/api/memos/${id}`, { data: { deadline: "2099-01-05T23:59:00+09:00" } });
  await openSheet(page, "締め切りを自分で決めた");
  await input(page).fill("やっぱり別の日");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toHaveText(/^メモに足した。締め切りは自分で決めたまま/, { timeout: 15000 });
  const release = stateLine(page).getByRole("button", { name: "AIに任せる" });
  const req = page.waitForRequest((r) => r.method() === "PATCH" && r.url().endsWith(id));
  await release.click();
  expect((await req).postDataJSON()).toEqual({ release: ["deadline"] });
  await expect(sheet(page).getByRole("img", { name: "自分で決めた" })).toHaveCount(0);
});

test("手で決めた項目が2つ以上なら知らせるだけで、一括の「AIに任せる」は出さない", async ({ page }) => {
  const id = await seed(page, "二つ自分で決めた");
  await page.request.patch(`/api/memos/${id}`, { data: { deadline: "2099-01-05T23:59:00+09:00", effortMinutes: 60 } });
  await openSheet(page, "二つ自分で決めた");
  await input(page).fill("足しておく");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toHaveText("メモに足した。締め切り・作業量は自分で決めたまま", { timeout: 15000 });
  await expect(stateLine(page).getByRole("button")).toHaveCount(0);
});

test("手で決めた項目があっても、変わったときは「整理し直した」から始める", async ({ page }) => {
  const id = await seed(page, "題だけ変わる");
  await page.request.patch(`/api/memos/${id}`, { data: { deadline: "2099-01-05T23:59:00+09:00" } });
  await stubGet(page, id, (json) => ({ ...json, memo: { ...json.memo, reorganizing: false, title: "題が変わった" } }));
  await openSheet(page, "題だけ変わる");
  await input(page).fill("言い直す");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toHaveText(/^整理し直した。締め切りは自分で決めたまま/, { timeout: 15000 });
});

test("閉じて開き直しても、整理中のメモは追いかけ直す", async ({ page }) => {
  const id = await seed(page, "開き直すメモ");
  await stubList(page, id, { reorganizing: true });
  await stubGet(page, id, (json, n) => ({ ...json, memo: { ...json.memo, reorganizing: n < 2 } }));
  await openSheet(page, "開き直すメモ");
  await expect(stateLine(page)).toHaveText("整理し直してる…");
  await expect(stateLine(page)).toHaveText("メモに足した。内容はそのまま", { timeout: 10000 });
});

test("開いたとき整理し直しに失敗しているメモは「もう一度」が出る", async ({ page }) => {
  const id = await seed(page, "失敗のまま残ったメモ");
  await stubList(page, id, { reorganizing: true, reorganizeFailed: true });
  await openSheet(page, "失敗のまま残ったメモ");
  await expect(stateLine(page)).toContainText("足したけど整理し直せなかった");
  await expect(stateLine(page).getByRole("button", { name: "もう一度" })).toBeVisible();
});

test("AIが失敗したら足したままにして「もう一度」で再整理を頼める", async ({ page }) => {
  const id = await seed(page, "失敗するメモ");
  let failing = true;
  await stubGet(page, id, (json) => ({ ...json, memo: { ...json.memo, reorganizing: failing, reorganizeFailed: failing } }));
  await openSheet(page, "失敗するメモ");
  await input(page).fill("足したけど失敗");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toContainText("足したけど整理し直せなかった", { timeout: 10000 });
  await expect(sheet(page).locator("[data-note]").filter({ hasText: "足したけど失敗" })).toBeVisible();
  failing = false;
  const req = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith(`/api/memos/${id}/organize`));
  await stateLine(page).getByRole("button", { name: "もう一度" }).click();
  await req;
  await expect(stateLine(page)).toHaveText("メモに足した。内容はそのまま", { timeout: 10000 });
});

test("整理し直しが約20秒終わらなくても「整理し直してる…」のままにせず、失敗とも言わない", async ({ page }) => {
  test.setTimeout(60_000);
  const id = await seed(page, "いつまでも終わらない");
  await stubGet(page, id, (json) => ({ ...json, memo: { ...json.memo, reorganizing: true, reorganizeFailed: false } }));
  await openSheet(page, "いつまでも終わらない");
  await input(page).fill("待ちぼうけ");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toHaveText("整理し直してる…");
  await expect(stateLine(page)).toHaveText("", { timeout: 30000 });
  await expect(stateLine(page).getByRole("button")).toHaveCount(0);
});

test("送信に失敗したら文字は入力欄に残り、つながってからと知らせる", async ({ page }) => {
  const id = await seed(page, "送れないメモ");
  await page.route(`**/api/memos/${id}/notes`, (route) => route.abort());
  await openSheet(page, "送れないメモ");
  await input(page).fill("残ってほしい文");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toHaveText("つながってからもう一度やってみて");
  await expect(input(page)).toHaveValue("残ってほしい文");
  await expect(sheet(page).locator("[data-note]")).toHaveCount(0);
});

test("電波がないときは送らず、下書きを残す", async ({ page }) => {
  await seed(page, "電波がないメモ");
  await openSheet(page, "電波がないメモ");
  await page.context().setOffline(true);
  let posted = false;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/notes")) posted = true;
  });
  await input(page).fill("あとで送る");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toHaveText("つながってからもう一度やってみて");
  await expect(input(page)).toHaveValue("あとで送る");
  expect(posted).toBe(false);
  await page.context().setOffline(false);
});

test("下書きはシートを閉じても再読み込みしても残り、送れたら消える", async ({ page }) => {
  const id = await seed(page, "下書きのメモ");
  await openSheet(page, "下書きのメモ");
  await input(page).fill("書きかけ");
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await rowOf(page, "下書きのメモ").locator(".row-main").click();
  await expect(input(page)).toHaveValue("書きかけ");
  await page.reload();
  await rowOf(page, "下書きのメモ").locator(".row-main").click();
  await expect(input(page)).toHaveValue("書きかけ");
  expect(await page.evaluate((k) => localStorage.getItem(k), `atodeyaro:note-draft:v1:${id}`)).toBe("書きかけ");
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(sheet(page).locator("[data-note]")).toHaveCount(1);
  await expect(stateLine(page)).toContainText("メモに足した。内容はそのまま", { timeout: 15000 });
  expect(await page.evaluate((k) => localStorage.getItem(k), `atodeyaro:note-draft:v1:${id}`)).toBeNull();
});

test("付け足しが3件以上なら最新2件だけ見せ、「前の1件も見る」で全部出す", async ({ page }) => {
  const id = await seed(page, "三つ足したメモ");
  await addNotes(page, id, ["一つ目の足し", "二つ目の足し", "三つ目の足し"]);
  await openSheet(page, "三つ足したメモ");
  const notes = sheet(page).locator("[data-note]");
  await expect(notes).toHaveCount(2);
  await expect(notes.nth(0)).toContainText("二つ目の足し");
  await expect(notes.nth(1)).toContainText("三つ目の足し");
  await expect(notes.nth(1)).toContainText(/\d{1,2}\/\d{1,2}\([日月火水木金土]\) \d{1,2}:\d{2} 付け足し/);
  await sheet(page).getByRole("button", { name: "前の1件も見る" }).click();
  await expect(notes).toHaveCount(3);
  await expect(notes.nth(0)).toContainText("一つ目の足し");
  await expect(sheet(page).getByRole("button", { name: /前の.*件も見る/ })).toHaveCount(0);
});

test("2件までは折りたたまない", async ({ page }) => {
  const id = await seed(page, "二つ足したメモ");
  await addNotes(page, id, ["一つ目", "二つ目"]);
  await openSheet(page, "二つ足したメモ");
  await expect(sheet(page).locator("[data-note]")).toHaveCount(2);
  await expect(sheet(page).getByRole("button", { name: /前の.*件も見る/ })).toHaveCount(0);
});

test("Enter は改行で、送るのはボタンだけ。入力欄は伸びる", async ({ page }) => {
  await seed(page, "改行のメモ");
  await openSheet(page, "改行のメモ");
  let posted = false;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/notes")) posted = true;
  });
  const before = (await input(page).boundingBox())!.height;
  expect(before).toBeGreaterThanOrEqual(44);
  await input(page).click();
  await page.keyboard.type("一行目");
  await page.keyboard.press("Enter");
  await page.keyboard.type("二行目");
  await page.keyboard.press("Enter");
  await page.keyboard.type("三行目");
  await expect(input(page)).toHaveValue("一行目\n二行目\n三行目");
  expect((await input(page).boundingBox())!.height).toBeGreaterThan(before);
  expect(posted).toBe(false);
  for (let i = 0; i < 12; i++) await page.keyboard.press("Enter");
  expect((await input(page).boundingBox())!.height).toBeLessThanOrEqual(140);
});

test("10000字を超えたら送らず「長すぎて送れない。分けて送って」", async ({ page }) => {
  await seed(page, "長すぎるメモ");
  await openSheet(page, "長すぎるメモ");
  await input(page).fill("あ".repeat(10001));
  await expect(sheet(page).getByText("1文字オーバー")).toBeVisible();
  await sheet(page).getByRole("button", { name: "送る" }).click();
  await expect(stateLine(page)).toHaveText("長すぎて送れない。分けて送って");
  await expect(input(page)).toHaveValue("あ".repeat(10001));
});
