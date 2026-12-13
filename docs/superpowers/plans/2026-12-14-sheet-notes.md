# 詳細シートの作り直し・付け足す Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 詳細シートの見た目を整理し、話して付け足す・言い直すとAIが整理し直す機能を作る。
**Spec:** `docs/superpowers/specs/2026-12-14-sheet-notes-design.md`（値・文言・挙動はすべてここ）

## Global Constraints
- 文言は `src/copy/ja.ts`、バディ口調、「！」と絵文字なし。色の役割（緑＝操作・完了、藍＝AI、橙＝締め切りだけ、赤なし）、ライト／ダーク。押せる範囲44px以上、入力16px以上、`prefers-reduced-motion`。
- 本番DBは neon-http（トランザクションなし、配列パラメータを避ける）。マイグレーションは追加のみ。
- AIの費用の上限（1回の依頼ごとに最大3回、lease）を壊さない。rawText は変えない。手で直した項目は AI が書き換えない。
- 既存の仕組み（端末キャッシュ、送信待ちの列、世代カウンター、整理中のポーリング、シートの直列キュー、undo）を壊さない。

## Review Focus
1. 整理中に付け足しが届いても、付け足しは無視されず、最終的に反映される。→ Task 1
2. 付け足しの再送（同じキー）で二重に挿入・二重に再整理されない。→ Task 1
3. 「金曜じゃなくて月曜」：付け足しの日時を基準に月曜になる（指示文）。手で決めた締め切りは変わらず、知らせが出る。→ Task 1, 3
4. 吹き込み中に画面が消えても、下書きが残る。→ Task 3
5. 一覧に「整理中」が誤って出ない（再整理は pending にしない）。→ Task 1

### Task 1: 付け足しのデータ・API・再整理
**Files:** `src/db/schema.ts`＋マイグレーション, `src/memos/repo.ts`, `src/memos/validate.ts`, `src/app/api/memos/[id]/route.ts`（GET・release）, 新規 `src/app/api/memos/[id]/notes/route.ts`, `src/app/api/memos/[id]/organize/route.ts`, `src/notes/repo.ts`, `src/ai/run.ts`, `src/ai/after-save.ts`, `src/ai/organize.ts`, `src/ai/prompts/ja.ts`; Tests `tests/api/notes.test.ts`, `tests/ai/*`
**Spec:** §3
- [ ] 失敗するテスト（再送の冪等、attempts のリセット、整理中の付け足しが後で拾われる、pending にならない、release、DTO の項目、指示文に付け足しが日時つきで入る、手で直した項目は守られる）→ 実装 → PASS → コミット

### Task 2: シートの作り直し（見た目と項目カード）
**Files:** `src/home/MemoSheet.tsx`（必要なら小さな部品に分ける）, `src/app/globals.css`, `src/copy/ja.ts`; Tests `tests/e2e/sheet.spec.ts` の更新
**Spec:** §1（2〜4の付け足し部分を除く）, §2
- 項目カード（行を開く・同時に1つ）、手で直した印と「AIに任せる」（release を呼ぶ）、順位の行の矢印、下段「完了」＋「…」（やらない・ピンを外す）。既存の直列キュー・完了／やらないの outbox 経由・エラー表示はそのまま。
- [ ] 失敗するe2e → 実装 → PASS → コミット

### Task 3: 付け足す・言い直すの画面
**Files:** `src/home/MemoSheet.tsx`（スレッドと入力欄の部品）, `src/copy/ja.ts`, `src/app/globals.css`; Tests `tests/e2e/notes.spec.ts`
**Spec:** §1 の2〜4
- [ ] 失敗するe2e（送信→仮表示→整理し直してる…→整理し直した＋光る、変化なし、手で決めた項目の知らせと「AIに任せる」、失敗と「もう一度」、送信失敗で文字が残る、下書きが閉じても残る、3件以上で折りたたみ、Enterは改行）→ 実装 → PASS → コミット

### Task 4: 引っぱって更新（本人の追加の要望）
**Files:** `src/home/HomeShell.tsx`（または新規 `src/home/usePullToRefresh.ts`）, `src/app/globals.css`, `src/copy/ja.ts`; Test `tests/e2e/pull.spec.ts`
- ホームと「終わったもの」で、一番上までスクロールした状態から下に引っぱって離すと、一覧を取り直す（ページ全体の再読み込みはしない。端末キャッシュ・送信待ちの列・世代カウンターはそのまま。送信待ちの列も送る）。
- しきい値 64px。引っぱっている間は上に印（緑の丸の輪郭が引っぱりに合わせて描かれ、しきい値で塗られる）、離すと「更新中」→ 取り直し終わりで消える（`aria-live="polite"` に「更新した」）。動きを減らす設定では印をアニメーションさせず、文字だけ。
- 横スワイプ（行の完了・やらない）、詳細シート・メニュー・確認ダイアログが開いているとき、キーボード表示中は反応しない。iOS の画面全体の引っぱり（オーバースクロール）と二重にならないよう `overscroll-behavior-y: contain`。
- 取り直しに失敗したら既存の失敗表示。
- [ ] 失敗するe2e（タッチイベントで引っぱる → GET が1回走る、しきい値未満では走らない、シートが開いていると走らない、横スワイプでは走らない）→ 実装 → PASS → コミット
- **不具合（本人の報告）**：下にスワイプ（スクロールやはね返り）すると、画面下のメモ入力欄が上に動く。原因の見込み：`visualViewport` の scroll/resize（iOS のはね返りやアドレスバーの伸縮）でも `--kb-lift` を計算している。直し方：入力欄にフォーカスがあってキーボードが出ているときだけ lift を計算し、それ以外は0に固定。body に `overscroll-behavior-y: none`（はね返りで固定要素が揺れないように）。e2e：入力欄にフォーカスがない状態で visualViewport のスクロールを発火しても入力欄の位置が変わらない。
