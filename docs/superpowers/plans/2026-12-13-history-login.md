# 「終わったもの」・ログイン・手直し Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 終わったメモを振り返って戻せる画面を作り、ログイン画面と全体の見た目を「手作り感のない」水準に上げ、「やめる」を「やらない」に言い換える。

**Architecture:** 既存の Next.js 16 PWA に、`dropped_at` 列と `GET /api/history`（集計付き・keyset ページング）を足し、別ページ `/history` を作る。見た目は派生トークン（`--surface` `--line` `--text-sub`）と角丸・高さの規則に寄せる。戻す操作は既存の送信待ちの列を使う。

**Tech Stack:** 既存（Next.js 16.5, Drizzle, Neon/PGlite, Vitest, Playwright）

**Spec:** `docs/superpowers/specs/2026-12-13-history-login-design.md`（細部の値・文言はすべてここ。各タスクは該当する節を読むこと）

## Global Constraints
- 文言はすべて `src/copy/ja.ts`。話しかける場面はくだけたバディ口調、情報は短い名詞句。「！」と絵文字は使わない。
- 色はトークンのみ。緑＝操作・完了、藍＝AIが聞いている・夜だけ、橙＝締め切りだけ、赤なし。ライト／ダーク両方。
- 押せる範囲は44px以上、入力欄は16px以上、数字は tabular-nums。`prefers-reduced-motion` では動きを止める。
- ホームのJSを増やさない（履歴画面は別ルートで、ホームのバンドルに入れない）。ライブラリを足さない。
- 本番DBは neon-http（トランザクションなし）。マイグレーションは列の追加と埋め直しのみ。
- 既存の仕組み（端末キャッシュ優先、送信待ちの列、世代カウンター、整理中のポーリング、詳細シートの直列キュー、ログアウト）を壊さない。

## Review Focus
1. **「戻す」→「元に戻す」**：メモは元の日付の場所に戻り、まとめの数字も元に戻る。電波がないときも同じ。→ Task 4
2. **週の境目**：日曜23:59と月曜0:00（Asia/Tokyo）の完了が正しい週に数えられる。→ Task 1
3. **検索中の日本語入力**：変換中は検索せず、確定後300msで1回だけ検索する。→ Task 4
4. **429 のログイン**：ボタンが数え終わるまで押せず、0で戻る。リロードしても壊れない。→ Task 3
5. **既存の「やめた」データ**：埋め直した `dropped_at` で履歴に正しく並ぶ。→ Task 1

---

### Task 1: dropped_at・closedAt・履歴API
**Files:** Modify `src/db/schema.ts`, `src/memos/repo.ts`, `src/memos/validate.ts`, `src/app/api/memos/[id]/route.ts`; Create migration (`npm run db:generate` ＋ 埋め直しの SQL を同じマイグレーションに手で追記), `src/history/repo.ts`, `src/app/api/history/route.ts`; Test `tests/history/repo.test.ts`, `tests/api/history.test.ts`, `tests/memos/repo.test.ts`
**Spec:** §5
**Produces:** `HistoryItem`, `WeekStats` 型（`src/history/repo.ts` から export）、`listHistory(db, {cursor, q, kind, limit}, now)`, `weekStats(db, now)`, `GET /api/history`、`setStatus(db, id, status, now, closedAt?)`。
- [ ] 失敗するテスト：埋め直し（events あり／なし）、setStatus の各遷移で done_at／dropped_at、PATCH の closedAt（過去のみ有効、未来は無視）、keyset の2ページ目が重複も欠けもない、q（タイトル・原文、大文字小文字無視）、kind、週の境目（日曜23:59 と月曜0:00 Tokyo）、先週の件数、分類別、中央値（3件未満で null）、401。
- [ ] 実装 → 全テスト PASS → コミット

### Task 2: 言葉づかいと見た目の土台
**Files:** Modify `src/copy/ja.ts`, `src/app/globals.css`, `src/home/*.tsx`, `src/home/HeaderMenu.tsx`, `src/app/manifest.ts`, `src/app/layout.tsx`, `public/icons/*`, `src/app/favicon.ico`, `scripts/make-icons.mjs`, `docs/superpowers/specs/2026-12-13-atodeyaro-memo-design.md`（§8 の「やめる」）; Test 既存 e2e の更新 ＋ `tests/e2e/polish.spec.ts`
**Spec:** §1, §2
- 「やらない」への言い換え、「ログアウトしない」、アプリ名の統一。
- 派生トークンを定義し、既存の `opacity: 0.7`／その場しのぎの color-mix を置き換える。角丸・高さの規則。`:active`、トーストの登場、完了時のチェックの動き。
- 「…」メニューに「終わったもの」（`/history` へのリンク）を足し、区切り線、見た目を整える。
- ホームの空の状態、完了後の「終わったものから戻せる」（最初の3回、localStorage、失敗しても動く）。
- アイコン：緑の丸に白いチェックで favicon・192・512・apple-touch を作り直し、maskable を manifest に足す。
- [ ] 失敗するe2e（言い換えの文言、メニューの「終わったもの」、空の状態の2行目、ダーク時にトークンが効く）→ 実装 → 全e2e PASS → コミット

### Task 3: ログイン画面
**Files:** Modify `src/app/login/page.tsx`, `src/app/globals.css`, `src/copy/ja.ts`; Test `tests/e2e/login.spec.ts`
**Spec:** §3
- [ ] 失敗するe2e：アプリ名と一言が見える、表示／隠すの切り替え、401 で「パスワードがちがう」と内容が選択される、429（`page.route` で返す、Retry-After 3）でボタンが「あと3秒」から数えて0で押せる、通信失敗で「つながってない…」、成功でホームへ。
- [ ] 実装 → PASS → コミット

### Task 4: 「終わったもの」画面
**Files:** Create `src/app/history/page.tsx`, `src/history/HistoryShell.tsx`（＋必要なら小さな部品）, `src/history/cache.ts`; Modify `src/home/outbox.ts`（status 操作に任意の `closedAt`）, `src/copy/ja.ts`, `src/app/globals.css`; Test `tests/e2e/history.spec.ts`, `tests/history/cache.test.ts`
**Spec:** §4（行・まとめ・検索・絞り込み・ページング・戻す）
- 戻す／元に戻すは送信待ちの列を通す。元に戻すは `{status: 元の状態, closedAt: 元の時刻}`。
- まとめの数字は画面上ですぐ直す。最初のページとまとめは端末に保存（キー `atodeyaro:history:v1`、失敗しても動く）。
- [ ] 失敗するe2e：今週のまとめ（件数・先週比・分類・中央値）、空の週の文言、日ごとの見出しと件数、完了とやらないの見分け、行を開くと原文、検索（変換中は送らない：`compositionstart`〜`end` を発火して確認）、絞り込みと URL、50件を超えると次を読む、「戻す」でホームに戻る、「元に戻す」で元の日付の見出しに戻る、オフラインで戻す→復帰で送信。
- [ ] 実装 → 全テスト・tsc・eslint・build PASS → コミット

### Task 5: パスキー（Face ID）でのログイン
**Files:** Modify `src/db/schema.ts`（`passkeys`）＋マイグレーション, `src/lib/auth.ts`（チャレンジ Cookie の署名と検証）, `src/proxy.ts`（必要なら）, `src/app/login/page.tsx`, `src/home/HeaderMenu.tsx`, `src/home/HomeShell.tsx`（登録の案内）, `src/copy/ja.ts`, `.env.example`（`APP_ORIGIN`）, `README.md`; Create `src/passkeys/*.ts`, `src/app/api/passkeys/{register,login}/{options,verify}/route.ts`; Test `tests/api/passkeys.test.ts`, `tests/e2e/passkey.spec.ts`
**Spec:** §6
- e2e は Chromium の仮想認証器（CDP `WebAuthn.enable` ＋ `WebAuthn.addVirtualAuthenticator`、`isUserVerified: true`, `hasResidentKey: true`）で、パスワードでログイン → 登録 → ログアウト → 「Face IDで入る」でホームに入れる、を通す。
- API テスト：未ログインで register が401、チャレンジ Cookie なし／期限切れ／別の値で verify が失敗、login/verify の失敗が401、成功で session Cookie。
- [ ] 失敗するテスト → 実装 → 全テスト・tsc・eslint・build PASS → コミット
