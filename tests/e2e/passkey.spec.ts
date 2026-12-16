import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const PASSWORD = "e2e-password-e2e-password";
const FLAG = "atodeyaro:passkey:v1";
const OFFER = "次からFace IDで入れるようにする？";

/** A Chromium virtual authenticator: platform-like, resident keys, user verification always succeeds. */
async function addAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

async function passwordLogin(page: Page) {
  await page.goto("/login");
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  await page.reload(); // the cleared storage has no flag: the form is already open
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "入る", exact: true }).click();
  await expect(page.getByLabel("メニュー")).toBeVisible();
}

async function logoutFromMenu(page: Page) {
  await page.getByLabel("メニュー").click();
  await page.getByRole("menuitem", { name: "設定" }).click();
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
}

test.beforeEach(async ({ page }) => {
  await addAuthenticator(page);
});

test("パスワードで入る → 登録 → ログアウト → Face IDで入ってホームに着く", async ({ page }) => {
  await passwordLogin(page);
  await expect(page.getByText(OFFER)).toBeVisible();
  await page.getByRole("button", { name: "する" }).click();
  await expect(page.getByText("登録した。次からFace IDで入れる")).toBeVisible();
  await expect(page.getByText(OFFER)).toBeHidden();

  await logoutFromMenu(page);
  await expect(page.getByRole("button", { name: "Face ID / Touch ID で入る" })).toBeVisible();
  await expect(page.getByLabel("パスワード", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Face ID / Touch ID で入る" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("メニュー")).toBeVisible();
  // it is a real session: the API accepts the cookie
  expect((await page.request.get("/api/memos")).ok()).toBe(true);
});

test("「あとで」を押すと消え、この端末では次から出ない", async ({ page }) => {
  await passwordLogin(page);
  await expect(page.getByText(OFFER)).toBeVisible();
  await page.getByRole("button", { name: "あとで" }).click();
  await expect(page.getByText(OFFER)).toBeHidden();
  await logoutFromMenu(page);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "入る", exact: true }).click();
  await expect(page.getByLabel("メニュー")).toBeVisible();
  await expect(page.getByText(OFFER)).toBeHidden();
});

test("案内はパスワードで入った直後だけ（APIでログインして開いても出ない）", async ({ page }) => {
  const res = await page.request.post("/api/login", { data: { password: PASSWORD } });
  expect(res.ok()).toBe(true);
  await page.goto("/");
  await expect(page.getByLabel("メニュー")).toBeVisible();
  await expect(page.getByText(OFFER)).toBeHidden();
});

test("設定の「ログイン」カードの「Face IDを登録」（パスキー一覧の末尾）から登録できる", async ({ page }) => {
  const res = await page.request.post("/api/login", { data: { password: PASSWORD } });
  expect(res.ok()).toBe(true);
  await page.goto("/");
  await page.getByLabel("メニュー").click();
  await page.getByRole("menuitem", { name: "設定" }).click();
  const card = page.getByRole("region", { name: "ログイン" });
  const rows = card.getByRole("button");
  await expect(rows.last()).toHaveText("Face IDを登録");
  const keys = card.getByRole("button", { name: /^\d+\/\d+ 登録/ });
  await expect(rows).not.toHaveCount(0);
  const before = await keys.count(); // earlier tests of this file may have registered some already
  await rows.last().click();
  await expect(page.getByText("登録した。次からFace IDで入れる")).toBeVisible();
  await expect(keys).toHaveCount(before + 1);
  await expect(card.getByRole("button").last()).toHaveText("Face IDを登録");
});

test("パスキーの候補をキーボードに出すため、パスワード欄は webauthn 付き（開いたとき）", async ({ page }) => {
  await page.addInitScript((k) => localStorage.setItem(k, "1"), FLAG);
  await page.goto("/login");
  await expect(page.getByLabel("パスワード", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "パスワードで入る" }).click();
  await expect(page.getByLabel("パスワード", { exact: true })).toHaveAttribute("autocomplete", "current-password webauthn");
});

test("WebAuthn が無い端末では Face ID のボタンは出ず、パスワード欄が最初から開いている", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "PublicKeyCredential", { value: undefined, configurable: true });
  });
  await page.goto("/login");
  await expect(page.getByLabel("パスワード", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Face ID / Touch ID で入る" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "パスワードで入る" })).toHaveCount(0);
});

test("Face ID の確認をやめても（キャンセル）何も表示しない", async ({ page }) => {
  await page.goto("/login");
  await page.evaluate(() => {
    navigator.credentials.get = () => new Promise((_, reject) => setTimeout(() => reject(new DOMException("cancelled", "NotAllowedError")), 1300));
  });
  await page.getByRole("button", { name: "Face ID / Touch ID で入る" }).click();
  await page.waitForTimeout(1600);
  await expect(page.locator(".login-msg")).toHaveText("");
  await expect(page).toHaveURL(/\/login$/);
});

test("タップの直後（1秒以内）の NotAllowedError は「もう一度押して」", async ({ page }) => {
  await page.goto("/login");
  await page.evaluate(() => {
    navigator.credentials.get = () => Promise.reject(new DOMException("no activation", "NotAllowedError"));
  });
  await page.getByRole("button", { name: "Face ID / Touch ID で入る" }).click();
  await expect(page.locator(".login-msg")).toHaveText("うまくいかなかった。もう一度押して");
});

test("タップの時にネットワークを待たない：ライブラリと options は先に取ってある", async ({ page }) => {
  let optionCalls = 0;
  await page.route("**/api/passkeys/login/options", async (route) => {
    optionCalls++;
    await route.continue();
  });
  await page.goto("/login");
  await expect.poll(() => optionCalls).toBe(1);
  await page.waitForTimeout(500);
  // from here on, a tap must not fetch options again before the browser prompt
  await page.evaluate(() => {
    (window as unknown as { __getCalled: number }).__getCalled = 0;
    navigator.credentials.get = () => {
      (window as unknown as { __getCalled: number }).__getCalled++;
      return new Promise(() => {});
    };
  });
  await page.getByRole("button", { name: "Face ID / Touch ID で入る" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __getCalled: number }).__getCalled)).toBe(1);
  expect(optionCalls).toBe(1);
});

test("サーバーが断ると「うまくいかなかった。パスワードで入って」", async ({ page }) => {
  await page.route("**/api/passkeys/login/verify", (route) => route.fulfill({ status: 401, body: "{}" }));
  await page.goto("/login");
  // no passkey exists for this authenticator, so make the browser produce a response the server then refuses
  await page.route("**/api/passkeys/login/options", (route) => route.fulfill({ status: 500, body: "{}" }));
  await page.getByRole("button", { name: "Face ID / Touch ID で入る" }).click();
  await expect(page.locator(".login-msg")).toHaveText("うまくいかなかった。パスワードで入って");
});

test("options の取得中にボタンを押しても、1つの画面での取得は1回だけで Face ID で入れる", async ({ page }) => {
  await passwordLogin(page);
  await page.getByRole("button", { name: "する" }).click();
  await expect(page.getByText("登録した。次からFace IDで入れる")).toBeVisible();
  await logoutFromMenu(page);

  // Count options requests per document (the dev server may load the page twice; each load may ask once).
  await page.addInitScript(() => {
    const doc = String((Number(sessionStorage.getItem("docs")) || 0) + 1);
    sessionStorage.setItem("docs", doc);
    const orig = window.fetch;
    window.fetch = (input, init) => {
      if (String(input).includes("/api/passkeys/login/options")) sessionStorage.setItem(`opt${doc}`, String((Number(sessionStorage.getItem(`opt${doc}`)) || 0) + 1));
      return orig(input, init);
    };
  });
  await page.route("**/api/passkeys/login/options", async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await page.reload();
  await page.getByRole("button", { name: "パスワードで入る" }).click(); // starts the autofill ceremony on the same options
  await page.getByRole("button", { name: "Face ID / Touch ID で入る" }).click(); // while they are still loading
  await expect(page).toHaveURL(/\/$/);
  const counts = await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("opt")).map((k) => Number(sessionStorage.getItem(k))));
  expect(counts.length).toBeGreaterThan(0);
  for (const n of counts) expect(n).toBe(1);
});

test("4分たって options を取り直すと、待機中のオートフィルも新しいチャレンジでやり直す", async ({ page }) => {
  await page.addInitScript((k) => localStorage.setItem(k, "1"), FLAG);
  await page.addInitScript(() => {
    const w = window as unknown as { __gets: { mediation?: string; challenge: string; signal?: AbortSignal }[] };
    w.__gets = [];
    const orig = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = (o) => {
      const pk = o?.publicKey;
      const bytes = new Uint8Array(pk!.challenge as ArrayBuffer);
      w.__gets.push({ mediation: o?.mediation, challenge: btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), signal: o?.signal });
      return orig(o);
    };
  });
  await page.clock.install();
  const issued: string[] = [];
  page.on("response", async (res) => {
    if (res.url().includes("/api/passkeys/login/options")) issued.push((await res.json()).challenge);
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "パスワードで入る" }).click();
  await expect.poll(() => issued.length).toBe(1);
  const gets = () =>
    page.evaluate(() => (window as unknown as { __gets: { mediation?: string; challenge: string; signal?: AbortSignal }[] }).__gets.map((g) => ({ m: g.mediation, c: g.challenge, aborted: g.signal?.aborted })));
  await expect.poll(async () => (await gets()).filter((g) => g.m === "conditional").length).toBeGreaterThan(0);

  await page.clock.fastForward("05:00"); // past the 4 minute mark: the 60s timer renews the options
  await expect.poll(() => issued.length).toBe(2);
  await expect
    .poll(async () => {
      const cond = (await gets()).filter((g) => g.m === "conditional");
      return cond[cond.length - 1]?.c;
    })
    .toBe(issued[1]);
  const cond = (await gets()).filter((g) => g.m === "conditional");
  expect(cond.some((g) => g.c === issued[0] && g.aborted)).toBe(true); // the old challenge's ceremony was ended
});

test("端末にパスキーのしるしが無いと、パスワード欄が最初から開き、Face ID は下の副ボタン", async ({ page }) => {
  await page.goto("/login");
  await page.evaluate((k) => localStorage.removeItem(k), FLAG);
  await page.reload();
  await expect(page.getByLabel("パスワード", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "パスワードで入る" })).toHaveCount(0);
  const sub = page.getByRole("button", { name: "Face ID / Touch ID で入る" });
  await expect(sub).toBeVisible();
  await expect(sub).toHaveClass(/login-alt/);
});

test("Face ID の確認が終わらなくても「パスワードで入る」で開いて、パスワードで入れる", async ({ page }) => {
  await page.addInitScript((k) => localStorage.setItem(k, "1"), FLAG);
  await page.goto("/login");
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const orig = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = (o) => (o?.mediation === "conditional" ? orig(o) : new Promise(() => {}));
  });
  const passkey = page.getByRole("button", { name: "Face ID / Touch ID で入る" });
  await passkey.click();
  await expect(page.getByRole("button", { name: "確認中…" })).toBeVisible();
  await page.getByRole("button", { name: "パスワードで入る" }).click();
  await expect(page.getByLabel("パスワード", { exact: true })).toBeVisible();
  await expect(passkey).toBeEnabled();
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "入る", exact: true }).click();
  await expect(page.getByLabel("メニュー")).toBeVisible();
});

test("Face ID の確認をキャンセルすると、確認中が消えてボタンがまた押せる", async ({ page }) => {
  await page.addInitScript((k) => localStorage.setItem(k, "1"), FLAG);
  await page.goto("/login");
  await page.evaluate(() => {
    navigator.credentials.get = () => new Promise((_, reject) => setTimeout(() => reject(new DOMException("cancelled", "NotAllowedError")), 1300));
  });
  const passkey = page.getByRole("button", { name: "Face ID / Touch ID で入る" });
  await passkey.click();
  await expect(page.getByRole("button", { name: "確認中…" })).toBeVisible();
  await expect(passkey).toBeEnabled({ timeout: 4000 });
  await expect(page.getByRole("button", { name: "パスワードで入る" })).toBeEnabled();
});

test("60秒たっても終わらない確認は、確認中を外す", async ({ page }) => {
  await page.addInitScript((k) => localStorage.setItem(k, "1"), FLAG);
  await page.clock.install();
  await page.goto("/login");
  await page.evaluate(() => {
    navigator.credentials.get = () => new Promise(() => {});
  });
  await page.getByRole("button", { name: "Face ID / Touch ID で入る" }).click();
  await expect(page.getByRole("button", { name: "確認中…" })).toBeVisible();
  await page.clock.fastForward("01:05");
  await expect(page.getByRole("button", { name: "Face ID / Touch ID で入る" })).toBeEnabled();
});

test("登録するとしるしが付き、次からは Face ID が主ボタンでパスワード欄は閉じている", async ({ page }) => {
  await passwordLogin(page);
  expect(await page.evaluate((k) => localStorage.getItem(k), FLAG)).toBeNull();
  await page.getByRole("button", { name: "する" }).click();
  await expect(page.getByText("登録した。次からFace IDで入れる")).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), FLAG)).toBe("1");
  await logoutFromMenu(page);
  await expect(page.getByRole("button", { name: "Face ID / Touch ID で入る" })).toHaveClass(/login-btn-passkey/);
  await expect(page.getByLabel("パスワード", { exact: true })).toBeHidden();
});

test("Face ID で入れなかった（401）ら、しるしを消してパスワードを先に出す", async ({ page }) => {
  await passwordLogin(page);
  await page.getByRole("button", { name: "する" }).click();
  await expect(page.getByText("登録した。次からFace IDで入れる")).toBeVisible();
  await logoutFromMenu(page);
  await page.route("**/api/passkeys/login/verify", (route) => route.fulfill({ status: 401, body: "{}" }));
  await page.getByRole("button", { name: "Face ID / Touch ID で入る" }).click();
  await expect(page.locator(".login-msg")).toHaveText("この端末のFace IDが使えなくなってた。パスワードで入って");
  await expect(page.getByLabel("パスワード", { exact: true })).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), FLAG)).toBeNull();
});
