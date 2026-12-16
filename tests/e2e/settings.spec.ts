import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const PASSWORD = "e2e-password-e2e-password";
const OUTBOX = "atodeyaro:outbox:v1";
const CACHE = "atodeyaro:settings:v1";
const DEFAULTS = { morningTime: "07:30", nightTime: "23:00", dailyCap: 3 };

type Overview = { settings: typeof DEFAULTS; shortcutLastAt: string | null; passkeys: { id: string; name: string }[] };
const overview = async (page: Page): Promise<Overview> => (await page.request.get("/api/settings")).json();

async function addAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

async function addMemo(page: Page, text: string) {
  const res = await page.request.post("/api/memos", { data: { text, source: "web", idempotencyKey: crypto.randomUUID() } });
  expect(res.ok()).toBe(true);
}

test.beforeEach(async ({ page }) => {
  const res = await page.request.post("/api/login", { data: { password: PASSWORD } });
  expect(res.ok()).toBe(true);
  expect((await page.request.patch("/api/settings", { data: DEFAULTS })).ok()).toBe(true);
  for (const p of (await overview(page)).passkeys) await page.request.delete(`/api/passkeys/${encodeURIComponent(p.id)}`);
  await page.goto("/login");
  await page.evaluate(() => localStorage.clear());
});

test("「…」メニューから設定に入れる。戻るでホームへ", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "メニュー" }).click();
  await page.getByRole("menuitem", { name: "設定" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "設定", level: 1 })).toBeVisible();
  for (const h of ["通知", "ログイン", "データ"]) await expect(page.getByRole("heading", { name: h, level: 2 })).toBeVisible();
  await page.getByRole("link", { name: "戻る" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("朝・夜の時刻と1日の上限を変えられ、再読み込みしても残る。時刻は近い15分に丸める", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: /^朝 7:30/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^夜 23:00/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^1日の上限 3回/ })).toBeVisible();

  await page.getByRole("button", { name: /^朝 / }).click();
  const input = page.getByLabel("朝の時刻");
  await expect(input).toHaveAttribute("step", "900");
  expect(await input.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
  await expect(page.getByText("15分きざみで届く")).toBeVisible();
  await input.fill("08:07"); // not on a quarter hour: rounded to the nearest one
  await input.blur();
  await expect(page.getByRole("button", { name: /^朝 8:00/ })).toBeVisible();
  expect((await overview(page)).settings.morningTime).toBe("08:00");

  await page.getByRole("button", { name: /^夜 / }).click();
  await expect(page.getByRole("button", { name: /^朝 / })).toHaveAttribute("aria-expanded", "false"); // one open at a time
  await page.getByLabel("夜の時刻").fill("22:45");
  await page.getByLabel("夜の時刻").blur();
  await expect(page.getByRole("button", { name: /^夜 22:45/ })).toBeVisible();

  await page.getByRole("button", { name: /^1日の上限 / }).click();
  await expect(page.getByText("締め切りに間に合わないものだけは、上限を超えても送る")).toBeVisible();
  const chips = page.getByRole("group", { name: "1日の上限" }).getByRole("button");
  await expect(chips).toHaveText(["2回", "3回", "4回", "5回"]);
  await chips.nth(3).click();
  await expect(page.getByRole("button", { name: /^1日の上限 5回/ })).toBeVisible();
  expect((await overview(page)).settings).toEqual({ morningTime: "08:00", nightTime: "22:45", dailyCap: 5 });

  await page.reload();
  await expect(page.getByRole("button", { name: /^朝 8:00/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^夜 22:45/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^1日の上限 5回/ })).toBeVisible();
});

test("時刻は、ピッカーを閉じなくても少し待てば保存される。すぐ戻っても失われない", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: /^朝 / }).click();
  await page.getByLabel("朝の時刻").fill("10:00"); // no blur: the iOS picker may stay open
  await expect(page.getByRole("button", { name: /^朝 10:00/ })).toBeVisible();
  expect((await overview(page)).settings.morningTime).toBe("10:00");

  await page.getByRole("button", { name: /^夜 / }).click();
  await page.getByLabel("夜の時刻").fill("21:30");
  await page.getByRole("link", { name: "戻る" }).click(); // leaves before the wait is over
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(async () => (await overview(page)).settings.nightTime).toBe("21:30");
});

test("保存に失敗したら値が戻り、つながってからやり直すよう伝える", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: /^1日の上限 3回/ })).toBeVisible();
  await page.route("**/api/settings", (route) => (route.request().method() === "PATCH" ? route.abort() : route.continue()));

  await page.getByRole("button", { name: /^1日の上限 / }).click();
  await page.getByRole("group", { name: "1日の上限" }).getByRole("button", { name: "4回" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "つながってからもう一度やってみて" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^1日の上限 3回/ })).toBeVisible();

  await page.getByRole("button", { name: /^朝 / }).click();
  await page.getByLabel("朝の時刻").fill("09:00");
  await page.getByLabel("朝の時刻").blur();
  await expect(page.getByRole("button", { name: /^朝 7:30/ })).toBeVisible();
  expect((await overview(page)).settings).toEqual(DEFAULTS);
});

test("朝と夜を同じ時刻にはできない（値は変わらない）", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: /^朝 / }).click();
  await page.getByLabel("朝の時刻").fill("23:00");
  await page.getByLabel("朝の時刻").blur();
  await expect(page.getByRole("alert").filter({ hasText: "朝と夜は同じ時刻にできない" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^朝 7:30/ })).toBeVisible();
  expect((await overview(page)).settings).toEqual(DEFAULTS);
});

test("通知：この環境（鍵なし・許可なし）ではボタンを出さず、わけだけを書く", async ({ page }) => {
  await page.goto("/settings");
  const card = page.getByRole("region", { name: "通知" });
  // headless Chromium has notifications denied; a server without VAPID keys says 「鍵が入ってない」 instead. Either way: no button.
  await expect(card.locator(".set-state")).toContainText(/通知が切られてる|サーバーに通知の鍵が入ってない/);
  await expect(card.getByRole("button", { name: "オンにする" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "テスト通知" })).toHaveCount(0);
});

test.describe("通知の状態（この端末の購読を差し替えて確かめる）", () => {
  const fakePush = (page: Page, o: { subscribed: boolean; permission: NotificationPermission }) =>
    page.addInitScript((o) => {
      let perm = o.permission;
      let subscribed = o.subscribed;
      const sub = { endpoint: "https://push.example/e2e", toJSON: () => ({ endpoint: "https://push.example/e2e", keys: { p256dh: "p", auth: "a" } }) };
      const reg = { pushManager: { getSubscription: async () => (subscribed ? sub : null), subscribe: async () => ((subscribed = true), sub) } };
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: { getRegistration: async () => reg, register: async () => reg, ready: Promise.resolve(reg) },
      });
      Object.defineProperty(Notification, "permission", { configurable: true, get: () => perm });
      Notification.requestPermission = async () => ((perm = "granted"), "granted");
    }, o);
  const routes = async (page: Page, lastSuccessAt: string | null) => {
    await page.route("**/api/push/key", (r) => r.fulfill({ json: { publicKey: "AAAA" } }));
    await page.route("**/api/push/subscriptions", (r) => r.fulfill({ status: 201, json: { ok: true } }));
    await page.route("**/api/push/status", (r) => r.fulfill({ json: { lastSuccessAt } }));
  };

  test("オン：「この端末に届く」と最後に届いた時刻、右に「テスト通知」", async ({ page }) => {
    await fakePush(page, { subscribed: true, permission: "granted" });
    await routes(page, "2026-12-15T22:30:00.000Z"); // 12/16 7:30 in Tokyo
    await page.goto("/settings");
    const card = page.getByRole("region", { name: "通知" });
    await expect(card.getByText("この端末に届く")).toBeVisible();
    await expect(card.getByText("最後に届いた 12/16 7:30")).toBeVisible();
    await expect(card.getByRole("button", { name: "テスト通知" })).toBeVisible();
    await expect(card.getByRole("button", { name: "オンにする" })).toHaveCount(0);
  });

  test("サーバーに聞けないときは「鍵が入ってない」と言わない。503 のときだけそう言う", async ({ page }) => {
    await fakePush(page, { subscribed: false, permission: "default" });
    await page.route("**/api/push/key", (r) => r.abort());
    await page.goto("/settings");
    const card = page.getByRole("region", { name: "通知" });
    await expect(card.getByText("つながったら確かめる")).toBeVisible();
    await expect(card.getByText("サーバーに通知の鍵が入ってない")).toHaveCount(0);
    await page.unroute("**/api/push/key");
    await page.route("**/api/push/key", (r) => r.fulfill({ status: 503, json: { error: "unconfigured" } }));
    await page.reload();
    await expect(card.getByText("サーバーに通知の鍵が入ってない")).toBeVisible();
  });

  test("オン：まだ届いた記録がなければそう書く", async ({ page }) => {
    await fakePush(page, { subscribed: true, permission: "granted" });
    await routes(page, null);
    await page.goto("/settings");
    await expect(page.getByText("まだ届いた記録がない")).toBeVisible();
  });

  test("オフ：「この端末はオフ」→「オンにする」を押すとオンになる", async ({ page }) => {
    await fakePush(page, { subscribed: false, permission: "default" });
    await routes(page, null);
    await page.goto("/settings");
    const card = page.getByRole("region", { name: "通知" });
    await expect(card.getByText("この端末はオフ")).toBeVisible();
    await expect(card.getByRole("button", { name: "テスト通知" })).toHaveCount(0);
    await card.getByRole("button", { name: "オンにする" }).click();
    await expect(page.getByText("通知をオンにした")).toBeVisible();
    await expect(card.getByText("この端末に届く")).toBeVisible();
    await expect(card.getByRole("button", { name: "テスト通知" })).toBeVisible();
  });
});

test("パスキー：0件は「まだ登録してない」。登録 → 一覧 → 削除の確認 → 消える", async ({ page }) => {
  await addAuthenticator(page);
  await page.goto("/settings");
  await expect(page.getByText("まだ登録してない")).toBeVisible();

  await page.getByRole("button", { name: "Face IDを登録" }).click();
  await expect(page.getByText("登録した。次からFace IDで入れる")).toBeVisible();
  const keyRow = page.getByRole("button", { name: /^\d+\/\d+ 登録/ });
  await expect(keyRow).toBeVisible();
  await expect(keyRow).toContainText("まだ使ってない");
  await expect(page.getByText("まだ登録してない")).toHaveCount(0);
  const [{ id }] = (await overview(page)).passkeys;

  // open the screen again: the options fetched ahead now list this key as registered
  const ahead = page.waitForResponse((r) => r.url().endsWith("/api/passkeys/register/options"));
  await page.reload();
  expect((await (await ahead).json()).excludeCredentials).toHaveLength(1);
  await keyRow.click();
  await page.getByRole("button", { name: "このFace IDを消す" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(/\d+\/\d+ に登録した Face ID を消す。パスワードでは入れる/);
  await dialog.getByRole("button", { name: "消さない" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await overview(page)).passkeys).toHaveLength(1);

  await page.getByRole("button", { name: "このFace IDを消す" }).click();
  const deleting = page.waitForRequest((r) => r.method() === "DELETE");
  await page.getByRole("alertdialog").getByRole("button", { name: "消す", exact: true }).click();
  expect(new URL((await deleting).url()).pathname).toBe(`/api/passkeys/${encodeURIComponent(id)}`);
  await expect(page.getByText("消した", { exact: true })).toBeVisible();
  await expect(page.getByText("まだ登録してない")).toBeVisible();
  expect((await overview(page)).passkeys).toEqual([]);
  await expect(page.getByRole("button", { name: "Face IDを登録" })).toBeFocused();

  // registering again must reach the server (the options fetched before the deletion still listed the old key)
  await page.getByRole("button", { name: "Face IDを登録" }).click();
  await expect(page.getByText("登録した。次からFace IDで入れる")).toBeVisible();
  await expect.poll(async () => (await overview(page)).passkeys.length).toBe(1);
});

test("遅れて届いた古い読み込み結果で、保存した値が戻らない", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: /^1日の上限 3回/ })).toBeVisible();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  let first = true;
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() !== "GET" || !first) return route.continue();
    first = false;
    const old = await route.fetch(); // what the server said before the change
    await held;
    await route.fulfill({ response: old });
  });
  await page.reload();
  await page.getByRole("button", { name: /^1日の上限 3回/ }).click();
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH");
  await page.getByRole("group", { name: "1日の上限" }).getByRole("button", { name: "5回" }).click();
  await saved;
  const again = page.waitForResponse((r) => r.url().endsWith("/api/settings") && r.request().method() === "GET" && !first);
  release();
  await again;
  await page.waitForTimeout(300);
  await expect(page.getByRole("button", { name: /^1日の上限 5回/ })).toBeVisible();
  expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).settings.dailyCap, CACHE)).toBe(5);
});

test("時刻を選んでいる途中（ピッカーを閉じる前）に、入力欄の値が勝手に動かない", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: /^朝 / }).click();
  const input = page.getByLabel("朝の時刻");
  await input.focus();
  await input.fill("08:07");
  await expect(page.getByRole("button", { name: /^朝 8:00/ })).toBeVisible(); // saved, rounded
  await expect(input).toHaveValue("08:07");
  await input.blur();
  await expect(input).toHaveValue("08:00");
});

test("アプリが裏に回ったら、待たずに時刻を保存する", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: /^朝 / }).click();
  await page.getByLabel("朝の時刻").fill("09:30");
  const sent = page.waitForRequest((r) => r.method() === "PATCH", { timeout: 500 }); // sooner than the 700ms rest
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await sent;
  await expect.poll(async () => (await overview(page)).settings.morningTime).toBe("09:30");
});

test("データ：ショートカットの最後、書き出し（ダウンロード）に秘密が入らない", async ({ page }) => {
  await addAuthenticator(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true });
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
  });
  await page.goto("/settings");
  await page.getByRole("button", { name: "Face IDを登録" }).click();
  await expect(page.getByText("登録した。次からFace IDで入れる")).toBeVisible();
  await addMemo(page, "書き出すメモ");
  const shortcut = await page.request.post("/api/memos", {
    headers: { authorization: "Bearer e2e-token-e2e-token-e2e-token-e2e-token" },
    data: { text: "ショートカットから", source: "shortcut", idempotencyKey: "SECRET-IDEMPOTENCY-KEY" },
  });
  expect(shortcut.ok()).toBe(true);
  await page.reload();
  await expect(page.getByText(/最後に届いた \d+\/\d+ \d+:\d\d/).first()).toBeVisible();
  const [{ id: passkeyId }] = (await overview(page)).passkeys;

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "データを書き出す" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^atodeyaro-memo-\d{4}-\d{2}-\d{2}\.json$/);
  const text = await (await import("node:fs/promises")).readFile((await file.path())!, "utf8");
  const body = JSON.parse(text);
  expect(body.version).toBe(1);
  expect(body.memos.map((m: { rawText: string }) => m.rawText)).toEqual(expect.arrayContaining(["書き出すメモ", "ショートカットから"]));
  expect(Object.keys(body)).not.toEqual(expect.arrayContaining(["passkeys", "pushSubscriptions"]));
  for (const secret of ["SECRET-IDEMPOTENCY-KEY", passkeyId, "idempotency", "publicKey", "p256dh", "e2e-session-secret", "e2e-token"]) {
    expect(text, secret).not.toContain(secret);
  }
});

test.describe("書き出しの共有シート", () => {
  const stub = (page: Page, mode: "ok" | "abort" | "needs-second-tap") =>
    page.addInitScript((m) => {
      const w = window as unknown as { __shared: string[]; __calls: number };
      w.__shared = [];
      w.__calls = 0;
      Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true });
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async (data: { files: File[] }) => {
          w.__calls++;
          if (m === "abort") throw new DOMException("cancelled", "AbortError");
          // iOS home-screen app: the fetch before the first call used the tap up; the second tap works
          if (m === "needs-second-tap" && w.__calls === 1) throw new DOMException("no activation", "NotAllowedError");
          w.__shared.push(await data.files[0].text());
        },
      });
    }, mode);
  const shared = (page: Page) => page.evaluate(() => (window as unknown as { __shared: string[] }).__shared);

  test("共有できる端末では共有シートにファイルを渡す", async ({ page }) => {
    await stub(page, "ok");
    await page.goto("/settings");
    await page.getByRole("button", { name: "データを書き出す" }).click();
    await expect.poll(async () => (await shared(page)).length).toBe(1);
    expect(JSON.parse((await shared(page))[0]).version).toBe(1);
    await expect(page.getByText("書き出せなかった。もう一度")).toHaveCount(0);
  });

  test("共有をやめても（AbortError）失敗とは言わない", async ({ page }) => {
    await stub(page, "abort");
    await page.goto("/settings");
    await page.getByRole("button", { name: "データを書き出す" }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __calls: number }).__calls)).toBe(1);
    await expect(page.getByRole("button", { name: "データを書き出す" })).toBeVisible();
    await expect(page.getByText("書き出せなかった。もう一度")).toHaveCount(0);
    await expect(page.locator(".toast")).toHaveCount(0);
  });

  test("最初の共有が NotAllowedError なら、できたファイルを2回目のタップで渡す（失敗とは言わない）", async ({ page }) => {
    await stub(page, "needs-second-tap");
    await page.goto("/settings");
    await page.getByRole("button", { name: "データを書き出す" }).click();
    const again = page.getByRole("button", { name: "まとめた。もう一度押して渡す" });
    await expect(again).toBeVisible();
    await expect(page.getByText("書き出せなかった。もう一度")).toHaveCount(0);
    expect(await shared(page)).toEqual([]);
    await again.click();
    await expect.poll(async () => (await shared(page)).length).toBe(1);
    expect(JSON.parse((await shared(page))[0]).version).toBe(1);
    await expect(page.getByRole("button", { name: "データを書き出す" })).toBeVisible();
  });
});

test("書き出しの処理中は「まとめてる…」、失敗したら「書き出せなかった。もう一度」", async ({ page }) => {
  await page.route("**/api/export", async (route) => {
    await new Promise((r) => setTimeout(r, 500));
    await route.fulfill({ status: 500, body: "{}" });
  });
  await page.goto("/settings");
  await page.getByRole("button", { name: "データを書き出す" }).click();
  await expect(page.getByText("まとめてる…")).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "書き出せなかった。もう一度" })).toBeVisible();
  await expect(page.getByRole("button", { name: "データを書き出す" })).toBeEnabled();
});

test("前回の値を先に出し、読み込みに失敗しても消さない。初回の失敗は「読み込めなかった」", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: /^朝 7:30/ })).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), CACHE)).toContain("07:30");
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)!), settings: { morningTime: "06:15", nightTime: "22:00", dailyCap: 4 } })), CACHE);
  await page.route("**/api/settings", async (route) => {
    await new Promise((r) => setTimeout(r, 600));
    await route.abort();
  });
  await page.reload();
  await expect(page.getByRole("button", { name: /^朝 6:15/ })).toBeVisible(); // the device copy, at once
  await expect(page.getByRole("button", { name: /^1日の上限 4回/ })).toBeVisible();
  await page.waitForTimeout(900);
  await expect(page.getByRole("button", { name: /^朝 6:15/ })).toBeVisible();

  await page.evaluate((k) => localStorage.removeItem(k), CACHE);
  await page.reload();
  await expect(page.getByTestId("settings-skeleton")).toBeVisible();
  await expect(page.getByRole("button", { name: "読み込めなかった。もう一度" })).toBeVisible();
  await page.unroute("**/api/settings");
  await page.getByRole("button", { name: "読み込めなかった。もう一度" }).click();
  await expect(page.getByRole("button", { name: /^朝 7:30/ })).toBeVisible();
});

test.describe("ログアウト（設定の最下段）", () => {
  const outbox = (page: Page) => page.evaluate((k) => localStorage.getItem(k), OUTBOX);
  const goOffline = (page: Page) => page.route("**/api/**", (route) => route.abort());
  const toSettings = async (page: Page) => {
    await page.getByRole("button", { name: "メニュー" }).click();
    await page.getByRole("menuitem", { name: "設定" }).click();
    await expect(page).toHaveURL(/\/settings$/);
  };

  test("ログアウトすると、一覧・終わったもの・設定・未送信の端末データが消えて /login へ", async ({ page }) => {
    await page.goto("/");
    await toSettings(page);
    await expect(page.getByRole("button", { name: /^朝 7:30/ })).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), CACHE)).not.toBeNull();
    await page.evaluate((k) => localStorage.setItem(k, "[]"), OUTBOX); // an empty queue: nothing to confirm
    await page.evaluate(() => localStorage.setItem("atodeyaro:history:v1", "[]")); // something to erase
    const box = (await page.getByRole("button", { name: "ログアウト", exact: true }).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(52);
    await page.getByRole("button", { name: "ログアウト", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(
      await page.evaluate(([c, o]) => [localStorage.getItem(c), localStorage.getItem("atodeyaro:list:v1"), localStorage.getItem("atodeyaro:history:v1"), localStorage.getItem(o)], [CACHE, OUTBOX]),
    ).toEqual([null, null, null, null]);
    await page.goto("/settings");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("未送信があると確認が出る。やめると残り、フォーカスはログアウトのボタンに戻る", async ({ page }) => {
    await addMemo(page, "未送信になる");
    await addMemo(page, "もう一つ");
    await page.goto("/settings"); // online once: the device now holds a copy of the settings
    await expect(page.getByRole("button", { name: /^朝 7:30/ })).toBeVisible();
    await page.getByRole("link", { name: "戻る" }).click();
    await expect(page.getByText("未送信になる")).toBeVisible();
    await goOffline(page);
    await page.getByRole("button", { name: "完了" }).first().click();
    await toSettings(page);
    await page.getByRole("button", { name: "ログアウト", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toContainText("まだ送れていない変更が1件ある。ログアウトすると消える");
    await page.getByRole("button", { name: "ログアウトしない" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings$/);
    expect(await outbox(page)).toContain("done");
    await expect(page.getByRole("button", { name: "ログアウト", exact: true })).toBeFocused();
    // offline, 「ログアウトする」 cannot reach the server: nothing is erased and the failure is said
    await page.getByRole("button", { name: "ログアウト", exact: true }).click();
    await page.getByRole("button", { name: "ログアウトする" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "ログアウトできなかった。つながってからもう一度やってみて" })).toBeVisible();
    expect(await outbox(page)).toContain("done");
    expect(await page.evaluate((k) => localStorage.getItem(k), CACHE)).not.toBeNull();
    await expect(page).toHaveURL(/\/settings$/);
  });

  test("つながっていれば、送れていない変更を先に送ってからログアウトする（確認は出ない）", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByRole("button", { name: /^朝 7:30/ })).toBeVisible();
    const text = `先に送る ${Date.now()}`;
    await page.evaluate(([k, t]) => localStorage.setItem(k, JSON.stringify([{ kind: "create", text: t, idempotencyKey: crypto.randomUUID(), uid: crypto.randomUUID() }])), [OUTBOX, text]);
    await page.getByRole("button", { name: "ログアウト", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect((await page.request.post("/api/login", { data: { password: PASSWORD } })).ok()).toBe(true);
    const { memos } = await (await page.request.get("/api/memos")).json();
    expect(memos.map((m: { rawText: string }) => m.rawText)).toContain(text);
  });

  test("通信中の画面は操作できない。その間に積まれた変更は消さない", async ({ page }) => {
    await page.goto("/");
    await toSettings(page);
    await expect(page.getByRole("button", { name: /^朝 7:30/ })).toBeVisible();
    await page.route("**/api/logout", async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    await page.getByRole("button", { name: "ログアウト", exact: true }).click();
    const covered = await page.getByRole("button", { name: /^朝 / }).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== el;
    });
    expect(covered).toBe(true);
    await page.evaluate((k) => {
      const ops = JSON.parse(localStorage.getItem(k) ?? "[]");
      ops.push({ kind: "status", id: "x", status: "done", uid: crypto.randomUUID() });
      localStorage.setItem(k, JSON.stringify(ops));
    }, OUTBOX);
    await expect(page).toHaveURL(/\/login$/);
    expect(await outbox(page)).toContain('"id":"x"');
  });
});
