# あとでやろメモ Plan 1：入力から一覧までの縦の1本 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** iPhoneショートカットで吹き込んだメモが一瞬で保存され、ホーム画面（PWA）に即座に並び、完了・やめるができる状態を、実機で動く形で作る。

**Architecture:** Next.js App Router のAPIルートに保存・一覧・状態変更を置き、Postgres（Drizzle）に1回の書き込みで保存する。ホームはクライアント側の殻で、前回の一覧を localStorage から先に描き、裏でAPIから最新を取る。状態変更は楽観的に画面へ反映し、送信待ちの列（outbox）で再送する。AIによる整理・通知・夜の総括・ルール学習は後続の Plan 2〜4 で扱う。

**Tech Stack:** Next.js 16.5（App Router, TypeScript）, React 19.3, Drizzle ORM 0.45 + drizzle-kit 0.31, @neondatabase/serverless 1.2（本番）/ @electric-sql/pglite（テスト）, zod 4, Vitest 5, Playwright 1.66

**Spec:** `docs/superpowers/specs/2026-12-13-atodeyaro-memo-design.md`

**後続の計画（このPlanでは作らない）**
- Plan 2：AIによる整理（言い直し・分類・締め切り・作業量・あいまい判定）と、1件ずつの採点・朝の全体並べ直し・理由表示・メモ詳細シート
- Plan 3：Web Push、15分ごとの定時実行、朝の通知、締め切りの逆算リマインド、1日の上限、夜の総括
- Plan 4：完了記録からのルール提案、ルール画面、設定画面、「まだやる？」

## Global Constraints

- 言語は日本語のみ。画面の文言はすべて `src/copy/ja.ts` に置き、コンポーネントに直書きしない。
- 口調：話しかける場面はくだけたバディ口調（保存の反応は「メモった」、空の一覧は「いまは何もない」）。情報は短い名詞句。感嘆符と絵文字は使わない。
- 色はCSS変数で、ライトとダークの両方を最初から持つ。緑＝操作・完了 `#2f6f5e`/`#7cc4ad`、藍＝AI・夜 `#3b4a7a`/`#a9b6ec`、橙＝締め切り `#a2561c`/`#e3a06b`、背景 `#f6f7f4`/`#141917`、文字 `#1d2420`/`#e6ebe7`。赤は使わない。
- Webフォントは使わない（system font stack）。行タイトル17px・600、補足13px、入力欄16px以上、数字は `tabular-nums`。
- 保存APIはAIを呼ばない1回のINSERTのみ。応答の目標は p95 500ms 以内。
- ホームにスピナーを出さない。ホームのJSは圧縮後およそ100KB以内。
- 入力欄は画面下に固定。スワイプは画面端から20px以上内側で始まったものだけ受け付ける。
- 認証：Web画面は環境変数 `APP_PASSWORD` でログインし、`SESSION_SECRET` で署名した長期Cookie。ショートカットは `Authorization: Bearer <API_TOKEN>`。
- 環境変数：`DATABASE_URL`, `APP_PASSWORD`, `SESSION_SECRET`, `API_TOKEN`。
- Node.js は 22 以上（Vercel の既定は 26）。

## Review Focus

1. **同じメモの再送**：ショートカットが失敗後に同じ `idempotencyKey` で再送しても、メモは1件だけで、2回目も200で同じidを返す。→ Task 3 にテスト追加
2. **空や巨大な入力**：空白だけの文は400。4000文字を超える文は400（黙って切らない）。→ Task 3
3. **トークンの誤り・欠落**：401を返し、本文に理由の詳細を出さない。Cookieもトークンもない一覧取得も401。→ Task 2, Task 3
4. **オフラインでの完了**：電波がない状態で完了 → 再読み込みしても完了のまま表示され、復帰時に送信される。→ Task 5
5. **端末保存が使えない・壊れている**：localStorage が例外を投げる、またはJSONが壊れていても、ホームはAPIから描画できる。→ Task 5

---

## File Structure

```
src/
  copy/ja.ts                 画面の文言
  db/schema.ts               Drizzle スキーマ（memos）
  db/client.ts               getDb()：本番 Neon / テスト PGlite
  lib/auth.ts                セッションCookieとBearerトークンの検証
  lib/sort-key.ts            小数の並びキー
  memos/repo.ts              メモのDB操作（作成・一覧・状態変更・場所付与）
  memos/validate.ts          zod スキーマ
  app/api/memos/route.ts             POST 作成 / GET 一覧
  app/api/memos/[id]/route.ts        PATCH 状態変更
  app/api/memos/[id]/place/route.ts  PATCH 場所付与
  app/api/login/route.ts             POST ログイン
  app/login/page.tsx
  app/page.tsx               ホーム（クライアントの殻を読み込むだけ）
  app/layout.tsx, app/globals.css, app/manifest.ts
  home/HomeShell.tsx         ホーム全体（クライアント）
  home/MemoRow.tsx, home/Composer.tsx, home/UndoToast.tsx
  home/cache.ts              localStorage の読み書き（失敗に強い）
  home/outbox.ts             送信待ちの列
public/sw.js, public/icons/*
src/proxy.ts                 未ログインを /login へ（Next.js 16 で middleware から改名）
tests/...                    Vitest（unit/api）、e2e/ は Playwright
docs/shortcut.md, README.md
```

---

### Task 1: プロジェクトの土台とDBスキーマ

**Files:**
- Create: `package.json`, `tsconfig.json`, `next.config.ts`, `vitest.config.ts`, `drizzle.config.ts`, `src/db/schema.ts`, `src/db/client.ts`, `src/lib/sort-key.ts`, `src/copy/ja.ts`, `src/app/layout.tsx`, `src/app/globals.css`, `.env.example`
- Test: `tests/lib/sort-key.test.ts`, `tests/db/schema.test.ts`

**Interfaces:**
- Produces:
  - `memos` テーブル：`id uuid pk default random`, `rawText text not null`, `title text null`, `category text null`, `deadline timestamptz null`, `effortMinutes int null`, `status text not null default 'open'`（`'open'|'done'|'dropped'`）, `sortKey double precision not null`, `pinnedUntil timestamptz null`, `priorityReason text null`, `appliedRuleIds text[] not null default '{}'`, `place text null`, `source text not null`（`'shortcut'|'web'|'line'`）, `idempotencyKey text null unique`, `createdAt timestamptz not null default now()`, `doneAt timestamptz null`
  - `getDb(): Db`（`DATABASE_URL` が `pglite:` で始まるか `NODE_ENV=test` なら PGlite、それ以外は Neon）
  - `createTestDb(): Promise<Db>`（PGlite をメモリで起動し、マイグレーションを適用）
  - `keyAfter(prev: number | null): number`, `keyBetween(a: number | null, b: number | null): number`
  - `copy` オブジェクト（`copy.saved = "メモった"`, `copy.empty = "いまは何もない"`, `copy.todayTop = "今日の3つ"`, `copy.undo = "元に戻す"`, `copy.done = "完了"`, `copy.drop = "やめる"`, `copy.composerPlaceholder = "メモする…"`, `copy.remaining = (n: number) => \`残り${n}\``）

- [ ] **Step 1:** `npx create-next-app@16.5.1 . --ts --app --src-dir --no-tailwind --eslint --import-alias "@/*"` で作成し、`drizzle-orm@0.45.4 @neondatabase/serverless@1.2.2 zod@4.6.7` と dev に `drizzle-kit@0.31.11 @electric-sql/pglite vitest@5.1.2 @playwright/test@1.66.0` を入れる。`package.json` に `"engines": {"node": ">=22"}` と scripts `test`（vitest run）, `e2e`（playwright test）, `db:generate`, `db:migrate` を足す。
- [ ] **Step 2: 失敗するテストを書く**

```ts
// tests/lib/sort-key.test.ts
test("keyAfter(null) は 1000", () => expect(keyAfter(null)).toBe(1000));
test("keyAfter(n) は n+1000", () => expect(keyAfter(5000)).toBe(6000));
test("keyBetween は両端の中点", () => expect(keyBetween(1000, 2000)).toBe(1500));
test("keyBetween(null, b) は b-1000", () => expect(keyBetween(null, 1000)).toBe(0));
test("keyBetween(a, null) は a+1000", () => expect(keyBetween(1000, null)).toBe(2000));

// tests/db/schema.test.ts
test("memos に挿入でき、既定値が入る", async () => {
  const db = await createTestDb();
  const [m] = await db.insert(memos).values({ rawText: "電球を買う", sortKey: 1000, source: "web" }).returning();
  expect(m.status).toBe("open");
  expect(m.appliedRuleIds).toEqual([]);
});
test("idempotencyKey は一意", async () => {
  const db = await createTestDb();
  await db.insert(memos).values({ rawText: "a", sortKey: 1, source: "web", idempotencyKey: "k1" });
  await expect(db.insert(memos).values({ rawText: "b", sortKey: 2, source: "web", idempotencyKey: "k1" })).rejects.toThrow();
});
```

- [ ] **Step 3:** `npx vitest run tests/lib tests/db` → FAIL（未定義）
- [ ] **Step 4:** 上の Interfaces どおりに実装する。`npm run db:generate` でマイグレーションを `drizzle/` に生成し、`createTestDb` はそれを適用する。`globals.css` に Global Constraints の色をトークンとして `:root` / `prefers-color-scheme: dark` / `[data-theme]` の3か所で定義し、`body` に背景色を明示し、system font stack を指定する。
- [ ] **Step 5:** `npx vitest run tests/lib tests/db` → PASS、`npm run build` → 成功
- [ ] **Step 6:** コミット `feat: scaffold app, memos schema, sort keys`

---

### Task 2: 認証（ログインCookieとBearerトークン）

**Files:**
- Create: `src/lib/auth.ts`, `src/app/api/login/route.ts`, `src/app/login/page.tsx`, `src/proxy.ts`
- Test: `tests/lib/auth.test.ts`, `tests/api/login.test.ts`

**Interfaces:**
- Consumes: `copy`
- Produces:
  - `signSession(now: Date): string` / `verifySession(token: string | undefined, now: Date): boolean`（HMAC-SHA256、`SESSION_SECRET`、有効期限180日）
  - `isAuthorized(req: Request): boolean`（`Authorization: Bearer` が `API_TOKEN` と定数時間比較で一致、またはCookie `session` が有効）
  - Cookie 名 `session`、`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=15552000`

- [ ] **Step 1: 失敗するテストを書く**

```ts
test("署名したセッションは検証を通る", () => expect(verifySession(signSession(now), now)).toBe(true));
test("181日後は無効", () => expect(verifySession(signSession(now), addDays(now, 181))).toBe(false));
test("改ざんされたセッションは無効", () => expect(verifySession(signSession(now) + "x", now)).toBe(false));
test("正しいBearerは通る", () => expect(isAuthorized(req({ authorization: `Bearer ${API_TOKEN}` }))).toBe(true));
test("違うBearerは通らない", () => expect(isAuthorized(req({ authorization: "Bearer nope" }))).toBe(false));
test("何もなければ通らない", () => expect(isAuthorized(req({}))).toBe(false));
// tests/api/login.test.ts
test("正しいパスワードで200とSet-Cookie", ...);    // status 200, set-cookie に "session="
test("違うパスワードで401、本文は {error:'unauthorized'} のみ", ...);
```

- [ ] **Step 2:** `npx vitest run tests/lib/auth.test.ts tests/api/login.test.ts` → FAIL
- [ ] **Step 3:** 実装する。`node:crypto` の `createHmac` と `timingSafeEqual` を使う。proxy（旧 middleware。実装前に `node_modules/next/dist/docs/` で書き方を確認する）は `/login`, `/api/login`, `/api/*`（API側で `isAuthorized` を判定）, `/manifest.webmanifest`, `/sw.js`, `/icons/*` 以外で、Cookie がなければ `/login` へリダイレクトする。ログイン画面は、パスワード欄（16px以上）とボタンだけにする。
- [ ] **Step 4:** テスト → PASS
- [ ] **Step 5:** コミット `feat: password session and bearer token auth`

---

### Task 3: 保存API・一覧API・状態変更API

**Files:**
- Create: `src/memos/validate.ts`, `src/memos/repo.ts`, `src/app/api/memos/route.ts`, `src/app/api/memos/[id]/route.ts`, `src/app/api/memos/[id]/place/route.ts`
- Test: `tests/memos/repo.test.ts`, `tests/api/memos.test.ts`

**Interfaces:**
- Consumes: `getDb`, `memos`, `keyAfter`, `isAuthorized`
- Produces:
  - `type MemoDTO = { id: string; rawText: string; title: string | null; status: "open"|"done"|"dropped"; sortKey: number; place: string | null; createdAt: string; doneAt: string | null }`
  - `createMemo(db, input: { text: string; source: "shortcut"|"web"; idempotencyKey?: string }): Promise<{ memo: MemoDTO; created: boolean }>`
  - `listOpenMemos(db): Promise<MemoDTO[]>`（`status='open'`、`sortKey` 昇順）
  - `setStatus(db, id: string, status: "open"|"done"|"dropped"): Promise<MemoDTO | null>`（done で `doneAt=now()`、open に戻すと `doneAt=null`）
  - `setPlace(db, id: string, place: string): Promise<MemoDTO | null>`
  - HTTP:
    - `POST /api/memos` body `{text, source?, idempotencyKey?}` → 201 `{memo}`（新規）/ 200 `{memo}`（同じキーの再送）
    - `GET /api/memos` → 200 `{memos: MemoDTO[]}`
    - `PATCH /api/memos/:id` body `{status}` → 200 `{memo}` / 404
    - `PATCH /api/memos/:id/place` body `{place}` → 200 / 404
    - いずれも未認証なら 401 `{error:"unauthorized"}`、検証エラーなら 400 `{error:"invalid"}`
  - 新しいメモの `sortKey` は、現在の最大値に対する `keyAfter`（初期ルール「古い順」で末尾に並ぶ）

- [ ] **Step 1: 失敗するテストを書く**（API テストはルートハンドラを `Request` で直接呼び、DB は `createTestDb()` に差し替える）

```ts
test("作成すると 201 と rawText が返る", ...);                       // status 201, memo.rawText === "例の資料まとめる"
test("前後の空白は削られる", ...);                                    // " 電球 " → "電球"
test("同じ idempotencyKey の再送は 200 で同じ id、件数は1", ...);      // Review Focus 1
test("空白だけは 400", ...);                                         // Review Focus 2
test("4001文字は 400、4000文字は 201", ...);                          // Review Focus 2
test("トークンなしは 401 で本文は {error:'unauthorized'}", ...);       // Review Focus 3
test("一覧は open のみ、sortKey 昇順（作成順）", ...);
test("done にすると一覧から消え doneAt が入る。open に戻すと戻る", ...);
test("dropped にすると一覧から消える", ...);
test("存在しない id の PATCH は 404", ...);
test("place を付けられる", ...);
```

- [ ] **Step 2:** `npx vitest run tests/memos tests/api/memos.test.ts` → FAIL
- [ ] **Step 3:** 実装する。検証は zod で行い、`text` は trim 後 1〜4000 文字、`idempotencyKey` は 1〜100 文字。作成は `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING` を使い、何も返らなければ既存の行を取得して `created:false` にする。AIは呼ばない。
- [ ] **Step 4:** テスト → PASS
- [ ] **Step 5:** コミット `feat: capture, list and status APIs`

---

### Task 4: ホーム画面（一覧・下部の入力欄・完了と元に戻す）

**Files:**
- Create: `src/app/page.tsx`, `src/home/HomeShell.tsx`, `src/home/MemoRow.tsx`, `src/home/Composer.tsx`, `src/home/UndoToast.tsx`
- Test: `tests/e2e/home.spec.ts`

**Interfaces:**
- Consumes: HTTP API（Task 3）、`copy`、`MemoDTO`
- Produces: `<HomeShell />`（props なし）。後続の Plan でメモ詳細シートや夜の総括への導線を足す場所になる。

画面の構成（spec §8 のホームのうち、このPlanで作る範囲）：

```
12/13(日)            残り15
今日の3つ
① ○ 来期予算案の資料をまとめる
② ○ 歯医者を予約する
③ ○ 田中さんに返信
─────────────────
 ○ 電球を買う
 …
[ メモする…            ↑ ]
```

- 上位3件は大きく番号付き、残りは小さな行で表示する。`title` がなければ `rawText` を表示する（Plan 2 で「整理中」の表示を足す）。
- 丸をタップか右スワイプで完了し、5秒間「元に戻す」を出す。左スワイプで「やめる」。スワイプは `touchstart` の x が 20px 以上、かつ画面幅−20px 以下のときだけ受け付ける。
- 入力欄は `position: fixed; bottom: 0` に置き、セーフエリアを足す。キーボードが出たら `visualViewport` に合わせて位置を上げる。送信後は欄を空にし、「メモった」を1.5秒出す。
- Webからの送信は `source:"web"` とし、`idempotencyKey` に `crypto.randomUUID()` を付ける。

- [ ] **Step 1: 失敗する e2e テストを書く**（Playwright、iPhone 15 のエミュレーション、テスト用の DB と `APP_PASSWORD` で起動）

```ts
test("ログイン後、入力したメモが一覧の末尾に出て『メモった』が出る", ...);
test("3件あると上位3件が『今日の3つ』に番号付きで並ぶ", ...);
test("完了 → 一覧から消え、『元に戻す』で戻る", ...);
test("空の一覧では『いまは何もない』", ...);
test("ホームにスピナー（role=progressbar）が一度も出ない", ...);
```

- [ ] **Step 2:** `npx playwright test tests/e2e/home.spec.ts` → FAIL
- [ ] **Step 3:** 実装する。`app/page.tsx` はサーバー側でDBを読まず、クライアントの `HomeShell` を描くだけにする（開く速さのため）。
- [ ] **Step 4:** e2e → PASS
- [ ] **Step 5:** コミット `feat: home list with bottom composer and undo`

---

### Task 5: 開く速さとオフライン（端末キャッシュ・送信待ちの列・PWA）

**Files:**
- Create: `src/home/cache.ts`, `src/home/outbox.ts`, `src/app/manifest.ts`, `public/sw.js`, `public/icons/icon-192.png`, `public/icons/icon-512.png`, `public/icons/apple-touch-icon.png`
- Modify: `src/home/HomeShell.tsx`, `src/app/layout.tsx`（SW 登録、`apple-mobile-web-app-capable`、`viewport-fit=cover`）
- Test: `tests/home/cache.test.ts`, `tests/home/outbox.test.ts`, `tests/e2e/offline.spec.ts`

**Interfaces:**
- Consumes: `MemoDTO`、HTTP API
- Produces:
  - `readCachedList(storage?: Storage): MemoDTO[] | null`（例外や壊れたJSONでは null）/ `writeCachedList(list: MemoDTO[], storage?: Storage): void`（例外は握りつぶす）。キー `atodeyaro:list:v1`
  - `type OutboxOp = { kind: "status"; id: string; status: "open"|"done"|"dropped" } | { kind: "create"; text: string; idempotencyKey: string }`
  - `enqueue(op: OutboxOp, storage?): void`、`pending(storage?): OutboxOp[]`、`flush(send: (op: OutboxOp) => Promise<boolean>, storage?): Promise<number>`（成功分を取り除き、残り件数を返す。順序は保つ）。キー `atodeyaro:outbox:v1`
  - `applyPending(list: MemoDTO[], ops: OutboxOp[]): MemoDTO[]`（未送信の変更を一覧に重ねる）

- [ ] **Step 1: 失敗するテストを書く**

```ts
test("壊れたJSONなら readCachedList は null", ...);                     // Review Focus 5
test("getItem が例外を投げても null、writeCachedList も投げない", ...);  // Review Focus 5
test("flush は成功した操作だけ取り除き、順序を保つ", ...);
test("applyPending は done の操作を一覧から除き、create を末尾に足す", ...);
// tests/e2e/offline.spec.ts
test("オフラインで完了 → 再読み込みしても消えたまま → オンライン復帰で送信される", ...);  // Review Focus 4
test("2回目に開くと、APIの応答前にキャッシュの一覧が描かれている", ...);  // API を2秒遅らせても1秒以内に行が見える
```

- [ ] **Step 2:** テスト → FAIL
- [ ] **Step 3:** 実装する。HomeShell は、①キャッシュに未送信の変更を重ねて即座に描画 → ②`GET /api/memos` で最新を取り、未送信の変更を重ねて差し替え・キャッシュ更新 → ③`flush` の順に動く。`online` と `visibilitychange`（表示に戻ったとき）でも②③を行う。`sw.js` はアプリの殻（HTML/JS/CSS）を stale-while-revalidate でキャッシュし、`/api/*` はキャッシュしない。manifest は `display: "standalone"`、`start_url: "/"`、`theme_color` と `background_color` は背景色のトークン値にする。
- [ ] **Step 4:** テスト → PASS。`npm run build` のルート別サイズで、`/` の First Load JS が約100KB（gzip）以内であることを確認する。
- [ ] **Step 5:** コミット `feat: instant open from cache, offline outbox, PWA shell`

---

### Task 6: iPhoneショートカット・デプロイ・実機での確認

**Files:**
- Create: `docs/shortcut.md`, `README.md`, `scripts/measure-capture.ts`
- Test: 実機での確認（下の手順）

**Interfaces:**
- Consumes: `POST /api/memos`, `PATCH /api/memos/:id/place`

- [ ] **Step 1:** `docs/shortcut.md` に、ショートカットの組み立て手順をアクション単位で書く。
  1. 「音声入力」→ テキスト
  2. 「UUIDを生成」相当（「テキスト」に「現在の日付」の UNIX 秒と乱数を組み合わせる）を `idempotencyKey` にする
  3. 「URLの内容を取得」で `POST {BASE_URL}/api/memos`（ヘッダ `Authorization: Bearer {API_TOKEN}`、JSON `{text, source:"shortcut", idempotencyKey}`）
  4. 成功したら「通知を表示」で文字起こしの結果を出す
  5. 失敗したら、`Shortcuts/atodeyaro-outbox.txt` に `idempotencyKey\ttext` の1行を追記する
  6. 起動時の最初に、その outbox ファイルの各行を同じ方法で再送し、成功した行を消す
  7. 最後に、待たせない別処理で「現在地を取得」→ 地名を `PATCH /api/memos/:id/place` に送る

  アクションボタン・背面タップへの割り当て方も書く。
- [ ] **Step 2:** `README.md` に以下を書く。
  - 「Deploy with Vercel」ボタン
  - 環境変数4つの意味
  - Neon の用意（Vercel Marketplace）と `npm run db:migrate`
  - ホーム画面への追加
  - ショートカットの導入（`docs/shortcut.md` へのリンク）
- [ ] **Step 3:** `scripts/measure-capture.ts` を作る。`BASE_URL` と `API_TOKEN` を受け取り、`POST /api/memos` を20回送って p50/p95 を出力し、作ったメモを `dropped` にして片づける。
- [ ] **Step 4:** Vercel にデプロイし、`npx tsx scripts/measure-capture.ts` を実行する。p95 が 500ms 以内であることを確認する。超えたら Neon の休止の設定と、関数のリージョンがDBと同じかを確認し、結果を README の「性能」欄に記録する。
- [ ] **Step 5:** 実機（iPhone）で、次を確認して結果を記録する。
  - ホーム画面に追加してログインできる
  - ショートカットからメモが入り、文字起こしが通知に出る
  - 機内モードで吹き込み → 解除して次に起動 → 再送される（重複しない）
  - 2回目に開いたとき、一覧がすぐ出る
- [ ] **Step 6:** コミット `docs: shortcut setup, README, capture latency script`
