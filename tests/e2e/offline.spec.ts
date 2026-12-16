import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { titleOf } from "./titles";

// Offline is simulated by aborting /api/*; the service worker is production-only and not involved here.
const goOffline = (page: Page) => page.route("**/api/**", (route) => route.abort());
const goOnline = async (page: Page) => {
  await page.unroute("**/api/**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
};
const serverTitles = async (page: Page) =>
  ((await (await page.request.get("/api/memos")).json()).memos as { rawText: string }[]).map((m) => m.rawText);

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
  await expect(page.locator("[data-memo-title]")).toHaveText(["先にあるメモ", "電球を買う"].map(titleOf));

  await page.reload();
  await expect(page.locator("[data-memo-title]")).toHaveText(["先にあるメモ", "電球を買う"].map(titleOf));

  await goOnline(page);
  await expect.poll(() => serverTitles(page)).toEqual(["先にあるメモ", "電球を買う"]);
  await expect(page.locator("[data-memo-title]")).toHaveText(["先にあるメモ", "電球を買う"].map(titleOf));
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
  await expect(page.locator("[data-memo-title]")).toHaveText(["サーバーにある", "手元のメモ"].map(titleOf));
  await expect(page.getByText("残り2")).toBeVisible();
});

test("最初のGETが失敗してもPOSTが成功したメモを『完全な一覧』扱いにしない（残りも出ない）", async ({ page }) => {
  await addMemo(page, "サーバーにある");
  let fail = true;
  await page.route("**/api/memos", (route) =>
    fail && route.request().method() === "GET" ? route.fulfill({ status: 500, body: "{}" }) : route.continue(),
  );
  await page.goto("/");
  await page.getByPlaceholder("メモする…").fill("いま書いた");
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByText("いま書いた")).toBeVisible();
  await expect(page.getByText("残り")).toHaveCount(0);
  await expect(page.getByText("サーバーにある")).toHaveCount(0);

  fail = false; // no online/visibility event: the backoff retry alone must recover
  await expect(page.locator("[data-memo-title]")).toHaveText(["サーバーにある", "いま書いた"].map(titleOf), { timeout: 8000 });
  await expect(page.getByText("残り2")).toBeVisible();
});

test("応答待ちのGETが古くても、その間に保存したメモは消えない", async ({ page }) => {
  await addMemo(page, "もとからある");
  let first = true;
  await page.route("**/api/memos", async (route) => {
    if (route.request().method() !== "GET" || !first) return route.continue();
    first = false;
    const res = await route.fetch(); // the server answers now ...
    await new Promise((r) => setTimeout(r, 1500)); // ... but the page only hears about it later
    await route.fulfill({ response: res });
  });
  await page.goto("/");
  await page.getByPlaceholder("メモする…").fill("途中で書く");
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByText("途中で書く")).toBeVisible();
  await page.waitForTimeout(2200);
  await expect(page.locator("[data-memo-title]")).toHaveText(["もとからある", "途中で書く"].map(titleOf));
});

test("送信中に完了にしても、メモは戻ってこない（二重表示もしない）", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("いまは何もない")).toBeVisible();
  await goOffline(page);
  await page.getByPlaceholder("メモする…").fill("送信中に消す");
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByText("送信中に消す")).toBeVisible();

  await page.unroute("**/api/**");
  await page.route("**/api/memos", async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByRole("button", { name: "完了" }).click();
  await expect(page.getByText("送信中に消す")).toHaveCount(0);
  await page.waitForTimeout(2000);
  await expect(page.getByText("送信中に消す")).toHaveCount(0);
  await expect.poll(() => serverTitles(page)).toEqual([]);
});

test("送信済みの直後に完了にしても、実体のメモが消える", async ({ page }) => {
  await page.goto("/");
  await goOffline(page);
  await page.getByPlaceholder("メモする…").fill("送ったあとで消す");
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByText("送ったあとで消す")).toBeVisible();
  await goOnline(page);
  await expect.poll(() => serverTitles(page)).toEqual(["送ったあとで消す"]);
  await expect(page.locator("[data-memo-title]")).toHaveCount(1);
  await page.getByRole("button", { name: "完了" }).click();
  await expect.poll(() => serverTitles(page)).toEqual([]);
  await expect(page.getByText("送ったあとで消す")).toHaveCount(0);
});

test("429 や 5xx では操作を捨てず、あとで送り直す", async ({ page }) => {
  await addMemo(page, "混んでいる");
  await page.goto("/");
  await expect(page.getByText("混んでいる")).toBeVisible();
  let status = 429;
  await page.route("**/api/memos/*", (route) =>
    route.request().method() === "PATCH" && status ? route.fulfill({ status, body: "{}" }) : route.continue(),
  );
  await page.getByRole("button", { name: "完了" }).click();
  await page.waitForTimeout(500);
  expect(await serverTitles(page)).toEqual(["混んでいる"]);
  await page.reload();
  await expect(page.getByText("混んでいる")).toHaveCount(0); // still pending, still hidden
  status = 0;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => serverTitles(page)).toEqual([]);
});

test("サーバーに断られたメモ（422）は捨てて、知らせる", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("いまは何もない")).toBeVisible();
  await goOffline(page);
  await page.getByPlaceholder("メモする…").fill("断られる");
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "メモった" })).toBeVisible(); // queued on the device
  await page.unroute("**/api/**");
  await page.route("**/api/memos", (route) =>
    route.request().method() === "POST" ? route.fulfill({ status: 422, body: "{}" }) : route.continue(),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("alert").filter({ hasText: "送れなかったメモがあった" })).toBeVisible();
  await expect(page.getByText("断られる")).toHaveCount(0);
});

test("端末に保存できないときは、保存したと言わずに文字を残す", async ({ page }) => {
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === "atodeyaro:outbox:v1") throw new Error("quota");
      return set.call(this, k, v);
    };
  });
  await page.goto("/");
  await goOffline(page);
  await page.getByPlaceholder("メモする…").fill("残るはず");
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "送れなかった" })).toBeVisible();
  await expect(page.getByPlaceholder("メモする…")).toHaveValue("残るはず");
  await expect(page.getByRole("status").filter({ hasText: "メモった" })).toHaveCount(0);
});

test.describe("ログアウト", () => {
  const OUTBOX = "atodeyaro:outbox:v1";
  const outbox = (page: Page) => page.evaluate((k) => localStorage.getItem(k), OUTBOX);
  // Logout lives at the bottom of the settings screen: reach it through the 「…」 menu (a client-side navigation).
  const openMenu = async (page: Page) => {
    await page.getByRole("button", { name: "メニュー" }).click();
    await page.getByRole("menuitem", { name: "設定" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  };
  // Leaves one unsent "done" op on the device and the confirmation open (page offline).
  async function queueOneAndAsk(page: Page) {
    await addMemo(page, "未送信になる");
    await addMemo(page, "もう一つ");
    await page.goto("/");
    await expect(page.getByText("未送信になる")).toBeVisible();
    await goOffline(page);
    await page.getByRole("button", { name: "完了" }).first().click();
    await openMenu(page);
    await expect(page.getByRole("alertdialog")).toContainText("まだ送れていない変更が1件ある。ログアウトすると消える");
  }
  const addOpBehindTheBack = (page: Page) =>
    page.evaluate((k) => {
      const ops = JSON.parse(localStorage.getItem(k) ?? "[]");
      ops.push({ kind: "status", id: "x", status: "done", uid: crypto.randomUUID() });
      localStorage.setItem(k, JSON.stringify(ops));
    }, OUTBOX);

  test("メニューからログアウト → /login に着き、/ を開くと /login に戻される", async ({ page }) => {
    await addMemo(page, "ログアウト前");
    await page.goto("/");
    await expect(page.getByText("ログアウト前")).toBeVisible();
    await openMenu(page);
    await expect(page).toHaveURL(/\/login$/);
    expect(await page.evaluate(() => [localStorage.getItem("atodeyaro:list:v1"), localStorage.getItem("atodeyaro:outbox:v1")])).toEqual([null, null]);
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("メニューはEscで閉じ、外側のタップは下の行に伝わらず閉じるだけ", async ({ page }) => {
    await addMemo(page, "下の行");
    await page.goto("/");
    const item = page.getByRole("menuitem", { name: "設定" });
    await page.getByRole("button", { name: "メニュー" }).click();
    await expect(item).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(item).toHaveCount(0);
    await page.getByRole("button", { name: "メニュー" }).click();
    const box = (await page.getByRole("button", { name: "完了" }).first().boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(item).toHaveCount(0);
    await expect(page.getByText("下の行")).toBeVisible(); // the tap did not complete the row
    await expect(page.getByRole("button", { name: "元に戻す" })).toHaveCount(0);
  });

  test("未送信がある → ログアウトしない で残り、フォーカスはログアウトのボタンに戻る", async ({ page }) => {
    await queueOneAndAsk(page);
    await page.getByRole("button", { name: "ログアウトしない" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings$/);
    expect(await outbox(page)).toContain("done");
    await expect(page.getByRole("button", { name: "ログアウト", exact: true })).toBeFocused();
  });

  test("ログアウトに失敗したら何も消さず、通知は確認の上に出る", async ({ page }) => {
    await queueOneAndAsk(page); // offline: the logout request cannot be sent
    await page.getByRole("button", { name: "ログアウトする" }).click();
    const toast = page.getByRole("alert").filter({ hasText: "ログアウトできなかった。つながってからもう一度やってみて" });
    await expect(toast).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(await outbox(page)).toContain("done");
    await expect(page).toHaveURL(/\/settings$/);
    const covered = await toast.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !el.contains(top);
    });
    expect(covered).toBe(false);
  });

  test("確認中に変更が増えたら、件数を出し直してもう一度聞く", async ({ page }) => {
    await queueOneAndAsk(page);
    await addOpBehindTheBack(page);
    await page.getByRole("button", { name: "ログアウトする" }).click();
    await expect(page.getByRole("alertdialog")).toContainText("2件");
    await expect(page).toHaveURL(/\/settings$/);
  });

  test("確認中に未送信が減ったら（送れた）、もう一度聞かずにログアウトする", async ({ page }) => {
    await queueOneAndAsk(page);
    await page.unroute("**/api/**");
    await page.route("**/api/memos/*", (route) => route.abort()); // logout works, memo sends do not
    await page.evaluate((k) => localStorage.removeItem(k), OUTBOX);
    await page.getByRole("button", { name: "ログアウトする" }).click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("ログアウト通信中に積まれた変更は消さない（ページは操作できない）", async ({ page }) => {
    await page.goto("/");
    await page.route("**/api/logout", async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    await openMenu(page);
    // nothing on the settings screen can be tapped while the request is out
    const covered = await page.getByRole("button", { name: /^朝 / }).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== el;
    });
    expect(covered).toBe(true);
    await expect(page.getByRole("button", { name: "ログアウト", exact: true })).toBeDisabled();
    await addOpBehindTheBack(page);
    await expect(page).toHaveURL(/\/login$/);
    expect(await outbox(page)).toContain('"id":"x"');
  });

  test("セッション切れ(401)では未送信を消さずにログイン画面へ", async ({ page }) => {
    await addMemo(page, "401になる");
    await page.goto("/");
    await expect(page.getByText("401になる")).toBeVisible();
    await goOffline(page);
    await page.getByRole("button", { name: "完了" }).click();
    await page.unroute("**/api/**");
    await page.route("**/api/**", (route) => route.fulfill({ status: 401, body: "{}" }));
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page).toHaveURL(/\/login$/);
    expect(await outbox(page)).toContain("done");
  });

  test("送信が401でも、書いたメモは端末に残してからログイン画面へ", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText("いまは何もない")).toBeVisible();
    await page.route("**/api/memos", (route) =>
      route.request().method() === "POST" ? route.fulfill({ status: 401, body: "{}" }) : route.continue(),
    );
    await page.getByPlaceholder("メモする…").fill("期限切れで書いた");
    await page.getByPlaceholder("メモする…").press("Enter");
    await expect(page).toHaveURL(/\/login$/);
    expect(await outbox(page)).toContain("期限切れで書いた");
  });
});
