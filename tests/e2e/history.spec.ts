import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const DAY = 86_400_000;

async function login(page: Page) {
  const res = await page.request.post("/api/login", { data: { password: "e2e-password-e2e-password" } });
  expect(res.ok()).toBe(true);
}

type Item = {
  id: string;
  title: string | null;
  rawText: string;
  category: string | null;
  status: "done" | "dropped";
  closedAt: string;
  createdAt: string;
};
type Stats = {
  weekStart: string;
  done: number;
  dropped: number;
  lastWeekDone: number;
  byCategory: { name: string; done: number }[];
  medianDaysToDone: number | null;
};

const stats = (o: Partial<Stats> = {}): Stats => ({
  weekStart: new Date(Date.now() - 2 * DAY).toISOString(),
  done: 0,
  dropped: 0,
  lastWeekDone: 0,
  byCategory: [],
  medianDaysToDone: null,
  ...o,
});

let seq = 0;
const item = (o: Partial<Item> & { closedAgo?: number; createdAgo?: number } = {}): Item => {
  seq++;
  const { closedAgo = 0, createdAgo = closedAgo + 3 * DAY, ...rest } = o;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    title: `題${seq}`,
    rawText: `原文${seq}`,
    category: null,
    status: "done",
    closedAt: new Date(Date.now() - closedAgo).toISOString(),
    createdAt: new Date(Date.now() - createdAgo).toISOString(),
    ...rest,
  };
};

/** Answers GET /api/history with `reply(url)`; returns the URLs asked. */
async function mockHistory(page: Page, reply: (url: URL) => object) {
  const asked: URL[] = [];
  await page.route("**/api/history*", (route) => {
    const url = new URL(route.request().url());
    asked.push(url);
    return route.fulfill({ json: reply(url) });
  });
  return asked;
}

/** A real memo, closed `closedAgo` ms ago. */
async function seedClosed(page: Page, text: string, status: "done" | "dropped", closedAgo = 0) {
  const res = await page.request.post("/api/memos", { data: { text, source: "web", idempotencyKey: crypto.randomUUID() } });
  expect(res.ok()).toBe(true);
  const { memo } = await res.json();
  const closedAt = new Date(Date.now() - closedAgo - 1000).toISOString();
  const patched = await page.request.patch(`/api/memos/${memo.id}`, { data: { status, closedAt } });
  expect(patched.ok()).toBe(true);
  return { id: memo.id as string, closedAt };
}

const serverOpenTexts = async (page: Page) =>
  ((await (await page.request.get("/api/memos")).json()).memos as { rawText: string }[]).map((m) => m.rawText);

test.beforeEach(async ({ page }) => {
  await login(page);
  await page.goto("/login");
  await page.evaluate(() => localStorage.clear());
});

test("今週のまとめ：件数・先週との比較・分類・中央値・やらない", async ({ page }) => {
  await mockHistory(page, () => ({
    items: [],
    nextCursor: null,
    stats: stats({
      done: 12,
      dropped: 3,
      lastWeekDone: 8,
      byCategory: [
        { name: "仕事", done: 7 },
        { name: "家", done: 3 },
        { name: "趣味", done: 2 },
      ],
      medianDaysToDone: 2,
    }),
  }));
  await page.goto("/history");
  const card = page.getByTestId("week-stats");
  await expect(card.locator(".hstats-num")).toHaveText("12");
  await expect(card).toContainText("今週");
  await expect(card).toContainText("12件 片付けた");
  await expect(card).toContainText("先週より4件多い");
  await expect(card).toContainText("仕事7・家3・趣味2");
  await expect(card).toContainText("メモから完了まで ふつう2日");
  await expect(card).toContainText("やらないと決めた 3件");
});

test("先週比：同じ／少ない／記録なし、中央値が1日未満・3件未満", async ({ page }) => {
  let current = stats();
  await mockHistory(page, () => ({ items: [], nextCursor: null, stats: current }));
  await page.goto("/history");
  const card = page.getByTestId("week-stats");

  for (const [s, shown, hidden] of [
    [stats({ done: 5, lastWeekDone: 5 }), "先週と同じペース", "メモから完了まで"],
    [stats({ done: 2, lastWeekDone: 15 }), "先週は15件", "先週より"],
    [stats({ done: 4, lastWeekDone: 0, medianDaysToDone: 0.4 }), "メモから完了まで その日のうち", "先週"],
  ] as const) {
    current = s;
    await page.reload();
    await expect(card).toContainText(shown);
    await expect(card).not.toContainText(hidden);
  }
  await expect(card).not.toContainText("やらないと決めた");
});

test("空の週・何もない新規の文言", async ({ page }) => {
  let current = stats({ lastWeekDone: 8 });
  await mockHistory(page, () => ({ items: [], nextCursor: null, stats: current }));
  await page.goto("/history");
  const card = page.getByTestId("week-stats");
  await expect(card).toContainText("今週はまだこれから");
  await expect(card).toContainText("先週は8件");

  current = stats();
  await page.reload();
  await expect(page.getByText("終わったものがここに並ぶ")).toBeVisible();
});

test("日ごとの見出しと件数、完了とやらないの見分け", async ({ page }) => {
  await mockHistory(page, () => ({
    items: [
      item({ title: "今日A", category: "仕事", closedAgo: 0, createdAgo: 3 * DAY }),
      item({ title: "今日B", category: null, closedAgo: 1000, createdAgo: 2000 }),
      item({ title: "昨日C", category: "家", status: "dropped", closedAgo: DAY }),
      item({ title: "古いD", closedAgo: 5 * DAY }),
      item({ title: "遠いE", closedAgo: 400 * DAY }),
    ],
    nextCursor: null,
    stats: stats({ done: 2 }),
  }));
  await page.goto("/history");
  const days = page.locator(".hday-head");
  await expect(days.nth(0)).toContainText("今日");
  await expect(days.nth(0)).toContainText("2件");
  await expect(days.nth(1)).toContainText("昨日");
  await expect(days.nth(1)).toContainText("1件");
  await expect(days.nth(2)).toHaveText(/^\d{1,2}\/\d{1,2}\(.\)\s*1件$/);
  await expect(days.nth(3)).toHaveText(/^\d{4}\/\d{1,2}\/\d{1,2}\(.\)\s*1件$/);

  const rowA = page.locator("[data-hrow]", { hasText: "今日A" });
  await expect(rowA).toContainText("仕事・3日で完了");
  await expect(rowA).toHaveAttribute("data-status", "done");
  await expect(page.locator("[data-hrow]", { hasText: "今日B" })).toContainText("その日に完了");
  const rowC = page.locator("[data-hrow]", { hasText: "昨日C" });
  await expect(rowC).toContainText("家・やらない");
  await expect(rowC).toHaveAttribute("data-status", "dropped");
});

test("行を開くと元の発言とメモした日時が出る（編集シートは開かない）", async ({ page }) => {
  await mockHistory(page, () => ({
    items: [item({ title: "短い題", rawText: "これが元の発言です" })],
    nextCursor: null,
    stats: stats({ done: 1 }),
  }));
  await page.goto("/history");
  await expect(page.getByText("これが元の発言です")).toHaveCount(0);
  await page.locator("[data-hrow] .hrow-main").click();
  await expect(page.getByText("これが元の発言です")).toBeVisible();
  await expect(page.getByText("メモした日時")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("検索：変換中は送らず、確定の300ms後に1回だけ。URLに残り、まとめは隠れる", async ({ page }) => {
  const asked = await mockHistory(page, (url) => ({
    items: url.searchParams.get("q") ? [item({ title: "資料A" }), item({ title: "資料B" })] : [item({ title: "ふつう" })],
    nextCursor: null,
    ...(url.searchParams.get("cursor") ? {} : { stats: stats({ done: 1 }) }),
  }));
  await page.goto("/history");
  await expect(page.getByTestId("week-stats")).toBeVisible();
  const withQ = () => asked.filter((u) => u.searchParams.get("q"));

  const box = page.getByRole("searchbox", { name: "終わったものを探す" });
  await box.evaluate((el) => el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
  await box.fill("し");
  await box.fill("資料");
  await page.waitForTimeout(600);
  expect(withQ()).toHaveLength(0);

  await box.evaluate((el) => el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "資料" })));
  await expect(page.getByText("「資料」 2件")).toBeVisible();
  expect(withQ()).toHaveLength(1);
  expect(withQ()[0].searchParams.get("q")).toBe("資料");
  expect(new URL(page.url()).searchParams.get("q")).toBe("資料");
  await expect(page.getByTestId("week-stats")).toHaveCount(0);

  await page.getByRole("button", { name: "検索を消す" }).click();
  await expect(page.getByTestId("week-stats")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("q")).toBeNull();
});

test("検索の0件は「見つからなかった」", async ({ page }) => {
  await mockHistory(page, (url) => ({
    items: url.searchParams.get("q") ? [] : [item()],
    nextCursor: null,
    stats: stats({ done: 1 }),
  }));
  await page.goto("/history?q=nothing");
  await expect(page.getByText("見つからなかった")).toBeVisible();
});

test("絞り込み：押すとサーバーに kind を送り、URLに残る。URLから開くと反映される", async ({ page }) => {
  const asked = await mockHistory(page, (url) => ({
    items: [item({ title: `kind-${url.searchParams.get("kind")}` })],
    nextCursor: null,
    stats: stats({ done: 1 }),
  }));
  await page.goto("/history");
  const group = page.getByRole("group", { name: "絞り込み" });
  await expect(group.getByRole("button", { name: "すべて" })).toHaveAttribute("aria-pressed", "true");
  await group.getByRole("button", { name: "やらない" }).click();
  await expect(page.getByText("kind-dropped")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("kind")).toBe("dropped");
  await group.getByRole("button", { name: "完了" }).click();
  await expect(page.getByText("kind-done")).toBeVisible();
  await group.getByRole("button", { name: "すべて" }).click();
  await expect(page.getByText("kind-all")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("kind")).toBeNull();

  await page.goto("/history?kind=dropped");
  await expect(page.getByRole("group", { name: "絞り込み" }).getByRole("button", { name: "やらない" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(asked.at(-1)?.searchParams.get("kind")).toBe("dropped");
});

test("50件を超えると「もっと前を見る」で次を読み、最後に「ここまで」", async ({ page }) => {
  const many = Array.from({ length: 55 }, (_, i) => item({ title: `多${i}`, closedAgo: i * 60_000 }));
  await mockHistory(page, (url) =>
    url.searchParams.get("cursor")
      ? { items: many.slice(50), nextCursor: null }
      : { items: many.slice(0, 50), nextCursor: "next", stats: stats({ done: 55 }) },
  );
  await page.goto("/history");
  await expect(page.locator("[data-hrow]")).toHaveCount(50);
  await expect(page.getByText("ここまで")).toHaveCount(0);
  await page.getByRole("button", { name: "もっと前を見る" }).click();
  await expect(page.locator("[data-hrow]")).toHaveCount(55);
  await expect(page.getByText("ここまで")).toBeVisible();
  await expect(page.getByRole("button", { name: "もっと前を見る" })).toHaveCount(0);

  // A refresh in the background replaces the first page only; the older rows already read stay.
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(500);
  await expect(page.locator("[data-hrow]")).toHaveCount(55);
  await expect(page.getByText("ここまで")).toBeVisible();
});

test("検索を変えている間は前の行が薄く残り（骨組みには戻らない）、答えで入れ替わる", async ({ page }) => {
  await page.route("**/api/history*", async (route) => {
    const q = new URL(route.request().url()).searchParams.get("q");
    if (q) await new Promise((r) => setTimeout(r, 800));
    await route.fulfill({ json: { items: [item({ title: q ? "新しい答え" : "前の行" })], nextCursor: null, stats: stats({ done: 1 }) } });
  });
  await page.goto("/history");
  await expect(page.getByText("前の行")).toBeVisible();
  await page.getByRole("searchbox").fill("あ");
  await expect(page.locator(".hlist")).toHaveAttribute("aria-busy", "true");
  await expect(page.getByText("前の行")).toBeVisible();
  await expect(page.locator(".hskel")).toHaveCount(0);
  await expect(page.getByText("新しい答え")).toBeVisible();
  await expect(page.locator(".hlist")).toHaveAttribute("aria-busy", "false");
});

test("開いた瞬間に履歴画面が、ホームで書いた送信待ちのメモを消さない", async ({ page }) => {
  const text = `送信待ち${Date.now()}`;
  await page.goto("/");
  await page.route("**/api/**", (route) => route.abort());
  await page.getByPlaceholder("メモする…").fill(text);
  await page.getByPlaceholder("メモする…").press("Enter");
  await expect(page.getByText(text)).toBeVisible();
  await page.unroute("**/api/**");
  await page.goto("/history"); // still "offline" as far as the outbox knows: it is sent from here
  await expect.poll(() => serverOpenTexts(page)).toContain(text);
  await page.goto("/");
  await expect(page.getByText(text)).toBeVisible();
});

test("送信中に「戻す」→「元に戻す」しても、両方送られて最後の状態になる", async ({ page }) => {
  const text = `往復${Date.now()}`;
  const seeded = await seedClosed(page, text, "done");
  await page.goto("/history");
  const row = page.locator("[data-hrow]", { hasText: text });
  await expect(row).toBeVisible();
  let first = true;
  await page.route("**/api/memos/*", async (route) => {
    if (route.request().method() === "PATCH" && first) {
      first = false;
      await new Promise((r) => setTimeout(r, 800));
    }
    await route.continue();
  });
  await row.locator(".hrow-restore").click();
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(row).toBeVisible();
  await expect
    .poll(async () => {
      const { items } = await (await page.request.get(`/api/history?q=${encodeURIComponent(text)}`)).json();
      return items[0]?.closedAt;
    })
    .toBe(seeded.closedAt);
  expect(await serverOpenTexts(page)).not.toContain(text);
});

test("「戻す」を続けて2回押しても送るのは1回", async ({ page }) => {
  const text = `二度押し${Date.now()}`;
  await seedClosed(page, text, "done");
  const patches: string[] = [];
  page.on("request", (r) => r.method() === "PATCH" && patches.push(r.url()));
  await page.goto("/history");
  const btn = page.locator("[data-hrow]", { hasText: text }).locator(".hrow-restore");
  await expect(btn).toBeVisible();
  await btn.evaluate((el) => {
    (el as HTMLButtonElement).click();
    (el as HTMLButtonElement).click();
  });
  await expect.poll(() => serverOpenTexts(page)).toContain(text);
  expect(patches).toHaveLength(1);
});

test("次の読み込みに失敗したら「読み込めなかった。もう一度」で再試行できる", async ({ page }) => {
  let fail = true;
  await page.route("**/api/history*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("cursor")) {
      if (fail) return route.fulfill({ status: 500, json: {} });
      return route.fulfill({ json: { items: [item({ title: "二枚目" })], nextCursor: null } });
    }
    return route.fulfill({ json: { items: [item({ title: "一枚目" })], nextCursor: "next", stats: stats({ done: 2 }) } });
  });
  await page.goto("/history");
  // The list is short, so the end is already in view and the next page is asked for by itself.
  const retry = page.getByRole("button", { name: "読み込めなかった。もう一度" });
  await expect(retry).toBeVisible();
  fail = false;
  await retry.click();
  await expect(page.getByText("二枚目")).toBeVisible();
});

test("履歴APIの401はログインへ", async ({ page }) => {
  await page.route("**/api/history*", (route) => route.fulfill({ status: 401, json: { error: "unauthorized" } }));
  await page.goto("/history");
  await expect(page).toHaveURL(/\/login$/);
});

test("戻るは / へのリンク", async ({ page }) => {
  await mockHistory(page, () => ({ items: [], nextCursor: null, stats: stats() }));
  await page.goto("/history");
  await expect(page.getByRole("link", { name: "戻る" })).toHaveAttribute("href", "/");
});

test("「戻す」で行が消えてまとめが減り、ホームに戻っている", async ({ page }) => {
  const text = `戻す対象${Date.now()}`;
  await seedClosed(page, text, "done");
  await seedClosed(page, `連れ${Date.now()}`, "done"); // so the count does not fall to zero
  await page.goto("/history");
  const row = page.locator("[data-hrow]", { hasText: text }).first();
  await expect(row).toBeVisible();
  const before = Number(await page.locator(".hstats-num").innerText());
  await row.locator(".hrow-restore").click();
  await expect(page.locator("[data-hrow]", { hasText: text })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "戻した" })).toBeVisible();
  await expect(page.locator(".hstats-num")).toHaveText(String(before - 1));
  await expect.poll(() => serverOpenTexts(page)).toContain(text);
  await page.goto("/");
  await expect(page.getByText(text)).toBeVisible();
});

test("「元に戻す」で元の日付の見出しの下に戻り、まとめも元に戻る。サーバーの完了日時も同じ", async ({ page }) => {
  const stamp = Date.now();
  const older = `三日前${stamp}`;
  const recent = `さっき${stamp}`;
  const o = await seedClosed(page, older, "done", 3 * DAY);
  await seedClosed(page, recent, "done");
  await page.goto("/history");
  const row = page.locator("[data-hrow]", { hasText: older });
  await expect(row).toBeVisible();
  const heading = await row.locator("xpath=ancestor::section[1]").locator(".hday-head").innerText();
  const statsBefore = await page.getByTestId("week-stats").innerText();

  await row.locator(".hrow-restore").click();
  await expect(page.locator("[data-hrow]", { hasText: older })).toHaveCount(0);
  await expect.poll(() => serverOpenTexts(page)).toContain(older);
  await page.getByRole("button", { name: "元に戻す" }).click();

  const back = page.locator("[data-hrow]", { hasText: older });
  await expect(back).toBeVisible();
  expect(await back.locator("xpath=ancestor::section[1]").locator(".hday-head").innerText()).toBe(heading);
  expect(await page.getByTestId("week-stats").innerText()).toBe(statsBefore);

  await expect.poll(async () => (await serverOpenTexts(page)).includes(older)).toBe(false);
  const res = await page.request.get(`/api/history?q=${encodeURIComponent(older)}`);
  const { items } = await res.json();
  expect(items[0].closedAt).toBe(o.closedAt);
});

test("オフラインで戻す → 復帰で送られる", async ({ page }) => {
  const text = `オフライン戻す${Date.now()}`;
  await seedClosed(page, text, "dropped");
  await page.goto("/history");
  const row = page.locator("[data-hrow]", { hasText: text });
  await expect(row).toBeVisible();

  await page.route("**/api/**", (route) => route.abort());
  await row.locator(".hrow-restore").click();
  await expect(page.locator("[data-hrow]", { hasText: text })).toHaveCount(0);
  expect(await serverOpenTexts(page)).not.toContain(text);

  await page.unroute("**/api/**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => serverOpenTexts(page)).toContain(text);
  await expect(page.locator("[data-hrow]", { hasText: text })).toHaveCount(0);
});
