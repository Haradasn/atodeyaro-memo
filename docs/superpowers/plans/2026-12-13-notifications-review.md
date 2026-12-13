# あとでやろメモ Plan 3：通知と夜の総括 Implementation Plan

**Goal:** Web Push で「朝の3つ」「締め切りの逆算リマインド」「夜の総括」を届け、1日の上限を守る。夜の総括の画面で、あいまいなメモへの質問に答え、明日の3つを確かめて並べ替えられるようにする。

**Spec:** `docs/superpowers/specs/2026-12-13-atodeyaro-memo-design.md`（§5.4〜§5.7, §6 の定時実行, §7, §8 の夜の総括）

**このPlanで作らないもの（Plan 4）:** 設定画面（時刻・上限・タイムゾーンの変更。今回は DB の `settings` 行に既定値を持つだけ）、ルールの提案と画面、週1回のルール提案カード、「まだやる？」、タイムゾーンの切り替え（今回は Asia/Tokyo 固定。既存の並び順と同じ）。

## 決めたこと（判断：Claude）

- **定時実行**：`GET /api/cron/tick` を15分ごとに呼ぶ。`Authorization: Bearer <CRON_SECRET>`（32文字以上）で守る。Vercel では `vercel.json` の `schedules` に `path` で書く（Vercel が同じヘッダーを付けて呼ぶ）。Vercel 以外の環境でも同じ URL を外から呼べるように、非公開の関数ではなくトークンで守った URL にしている（設計書 §6）。Vercel 以外では GitHub Actions などから同じ URL を叩く（README に例）。`POST` でも受ける。
- **重複防止**：送る前に `notifications` に一意キー（`morning:2026-12-14`、`night:2026-12-14`、`reminder:<memoId>:<締め切りISO>`）で行を入れる。入れられた実行だけが送る。全端末に送れなかったときは行を消し、次の実行で取り戻す。
- **取りこぼしの取り戻し**：朝と夜は、予定時刻から3時間以内なら次の実行で送る。それより遅れたら送らない（昼に「おはよう」は出さない）。
- **朝**：送る直前に全体を並べ直す（ピン留めの位置は動かさず、それ以外を基本ルールの順に詰める）。本文に上位3つ（番号付き）。翌朝に回したリマインドがあれば「そろそろ」として1行足す。開いているメモが0件なら送らない。
- **逆算リマインド**：締め切りと作業量があるメモ（作業量が無ければ60分とみなす）。着手の目安 = 締め切り − max(24時間, 作業量×16)×係数。その日（Asia/Tokyo）の12:00に送る。作業量15分→前日の昼、3時間→2日前の昼。係数は夜の総括の感想で 0.8 倍／1.25 倍（0.5〜2の範囲）。目安の時刻を過ぎ、締め切り前で、まだ開いているメモだけ送る。夜〜朝（夜の時刻〜朝の時刻）は送らず朝にまとめる。
- **1日の上限（既定3）**：朝と夜の分は常に確保し、リマインドに使えるのは「上限 − 2 − 今日送ったリマインド」。超える分は翌朝の通知にまとめる。ただし翌朝の時刻＋作業量が締め切りを過ぎるものは上限を超えても送る。
- **夜の総括の通知**：既定23:00。本文は質問の数と明日の3つの有無から作る。押すと `/review` を開く。
- **夜の総括の質問**：`clarifyQuestion` のある開いたメモから最大2問（古い順）。1日目に聞いた日を記録し、答えずに3日目を過ぎたら質問をやめる（メモの「?」の印は残る）。回答候補は、AIがあれば最近のメモの題名から2〜3個作る（失敗したら候補なし）。答えたら、元の発言＋回答をAIに渡して整理し直し、その1件だけ並べ直す。回答と質問は `clarifications` に残す。
- **夜の総括の感想カード**：前日以前に送ったリマインドのうち、行動から推定できないもの（通知から24時間以内に完了した→ちょうど、締め切りを過ぎて完了/未完了→遅すぎ、と推定する）を1晩1問まで「早すぎ／ちょうど／遅すぎ」で聞く。結果は `events`（`reminder_feedback`）に残し、係数を更新する。
- **通知をオンにする導線**：iOS はホーム画面のアプリ内でタップから許可を求める必要があるので、メニューに「通知をオンにする」と「テスト通知」を置く。ホームには、通知が未設定のとき1枚だけカード（「あとで」で消える）。許可が拒否されているときは設定アプリから直す旨を出す。
- **環境変数**：`VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`VAPID_SUBJECT`（省略時は `APP_ORIGIN`）、`CRON_SECRET`。未設定なら通知の API は 503 を返し、アプリの他の部分は動く。

## データ

- `settings`（1行、id=1）：morning_time '07:30', night_time '23:00', daily_cap 3, reminder_factor 1.0
- `push_subscriptions`：endpoint（一意）, p256dh, auth, created_at, last_success_at, failures
- `notifications`：id, kind（morning / night / reminder / test）, memo_id, dedupe_key（一意）, status（sending / sent / merged）, scheduled_for, sent_at, payload
- `clarifications`：id, memo_id, question, answer, candidates, status（pending / answered / given_up）, first_asked_on, last_asked_on, asked_days
- `events.kind` に `reminder_feedback` を足す

## Tasks

1. スキーマ・マイグレーション・`settings` の読み出し
2. 時刻の計算と通知の判定（純粋関数）：朝・夜の期限、逆算時刻、上限と繰り越し → `tests/notify/plan.test.ts`
3. 全体の並べ直し（ピンを保つ）→ `tests/ranking/rerank.test.ts`
4. Web Push の送信（`web-push`、404/410 で購読を消す）、購読 API、テスト送信 API、tick API → `tests/api/push.test.ts`, `tests/api/tick.test.ts`
5. service worker の `push` / `notificationclick`、メニューとホームのカード
6. 夜の総括 API（`GET /api/review`、回答、スキップ、感想）と整理し直し → `tests/api/review.test.ts`
7. 夜の総括の画面（藍、1ステップ1枚、進み具合の点）→ `tests/e2e/review.spec.ts`
8. README（環境変数、VAPID 鍵の作り方、外部からの定時実行）

## 実機で確かめること（デプロイ後、本人）

- ホーム画面のアプリから「通知をオンにする」→ 許可 →「テスト通知」が届く
- 朝7:30と夜23:00に届く。夜の通知を押すと夜の総括が開く
- 締め切り付きのメモで、前日（または2日前）の昼にリマインドが届く
