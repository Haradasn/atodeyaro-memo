# 「終わったもの」画面・ログイン画面・全体の手直し 設計

- 日付: 2026-12-13
- 状態: 承認済み（本人「お任せ」。デザインは Fable の提案）
- 親設計: `2026-12-13-atodeyaro-memo-design.md`

## 背景
本人の指摘：
1. 完了・取り下げたメモを見る画面がない。振り返り（今週どれだけ片付けたか）と、間違えたときに戻すことの両方に使いたい。
2. ログイン画面が簡素すぎて自作感が強い。
3. 「やめる」が「編集をやめる」とも読めて紛らわしい。
4. 自分の傾向の分析もほしい → AIによる傾向分析は Plan 4（ルール学習と同じデータを使う）。今回は簡単な集計だけを出す。

## 1. 言葉づかい
- タスクを取り下げる操作は「やらない」。トースト「やらないことにした」。履歴の表示「やらない」、集計「やらないと決めた n件」。
- ログアウト確認の取り消しボタン「やめておく」→「ログアウトしない」。
- アプリ名は「あとでやろメモ」に統一（`copy.appName`、manifest、title）。
- 親設計 §8 の「やめる」も「やらない」に直す。

## 2. 見た目の土台（全体）
- 派生トークン：`--surface: color-mix(in srgb, var(--text) 6%, var(--bg))`、`--line`（15%）、`--text-sub`（65%）。`opacity: 0.7` やその場しのぎの color-mix をこれに置き換える。
- 角丸：操作部品 14、パネル・シート 16、トースト 12。主ボタンの高さ 52。
- 押したときの反応：行とボタンに `:active`（背景 `--surface`、100ms）。トーストは150msで滑り込み。
- 完了の動き：ホームの丸が緑に塗られ、チェックが描かれる（ログイン画面の印と同じ動き）。`prefers-reduced-motion` では動かさない。
- 「…」メニュー：「終わったもの」→ 区切り線 → 「ログアウト」。`--surface`、角丸14、最小幅200、右上から120msで拡大表示。
- ホームの空の状態：丸の印＋「いまは何もない」＋「思いついたら下にどうぞ」（`--text-sub`）。
- 完了直後の案内：最初の数回だけ、完了のトーストのあとに「終わったものから戻せる」を出す（localStorage の回数、失敗しても動く）。
- アイコン：favicon とアプリアイコンを「緑の丸にチェック」の印にそろえ、manifest に maskable アイコンを足す。

## 3. ログイン画面
- 印（緑の丸に背景色のチェック、インラインSVG、64px）→ アプリ名「あとでやろ」＋「メモ」（「メモ」だけ `--action`、28px/700、システム書体）→ ひとこと「思いついたら言うだけ。順番は考えとく」（15px、`--text-sub`）→ フォーム。
- iPhone：1列、最大幅360、左右24。上から約12dvh＋セーフエリアの位置に置く（中央寄せにしない。キーボードでボタンが隠れないため）。下端に「自分専用」（12px）。
- PC（幅720以上）：同じ列を縦中央に。カードや枠は付けない。
- フォーム：iCloud キーチェーン用の隠しユーザー名（`autocomplete="username"`、値 "me"）。パスワード欄は高さ52・角丸14・`--surface`・1px `--line`、フォーカスで2px `--action`、文字17px、右端に「表示／隠す」。ボタン「入る」（全幅・52・`--action`）。送信中は「確認中…」（スピナーなし）。
- 読み込み時に印のチェックを一度だけ描く（350ms）。ログイン成功時にもう一度描いてから移動する。
- 状態（ボタンの下、高さを確保した `role="alert"`、14px）：
  - 401：欄を横に6px一度揺らす（動きを減らす設定では揺らさない）、内容を選択して再フォーカス、枠を2px `--text` にする。「パスワードがちがう」。赤や橙は使わない。
  - 429：欄とボタンを無効にし、ボタンに「あと48秒」と数える（`Retry-After` があれば使い、なければ60秒）。「何度かまちがえた。少し待ってからもう一度」。
  - 通信できない：「つながってない。電波を確認して」。
  - その他：「うまくいかなかった。もう一度やってみて」。

## 4. 「終わったもの」画面（`/history`、別ページ）
- 見出し：戻る（44px）＋「終わったもの」（20px/700）。入力欄は置かない。
- 今週のまとめ（`--surface`、角丸16、余白16、グラフなし）。週は月曜0時〜今（Asia/Tokyo）。
  - 「今週 12件 片付けた」（数字は34px/700の `--action`）
  - 先週との比較：多い「先週より4件多い」／同じ「先週と同じペース」／少ない「先週は15件」（事実だけ。「少ない」やマイナスは使わない）／先週の記録なし → 出さない
  - 分類：「仕事7・家3・趣味2」（0件は省く、色分けしない）
  - 「メモから完了まで ふつう2日」（中央値。1日未満は「その日のうち」。完了が3件未満なら出さない）
  - あれば「やらないと決めた 3件」（主の数字には足さない）
  - 今週ゼロ：「今週はまだこれから」＋先週があれば「先週は8件」。何もない新規：印の輪郭＋「終わったものがここに並ぶ」。連続記録やタイマーは出さない。
- 検索欄「終わったものを探す」（44px、`--surface`、消すボタン）。1文字から、入力の300ms後にサーバーで検索（タイトルと原文、大文字小文字を区別しない部分一致）。日本語変換中は検索しない。検索中はまとめを隠して「「資料」 4件」。0件は「見つからなかった」。
- 絞り込み「すべて｜完了｜やらない」（既存の `.view-switch` と同じ見た目）。検索語と絞り込みは URL（`?q=&kind=`）に `replaceState` で持つ。
- 日ごとの見出し（上に固定、13px/600 `--text-sub`）：「今日」「昨日」「12/10(水)」、別の年は「2026/11/28(土)」。右に「3件」。
- 行（最小48px）：
  - 完了：塗りつぶした緑の丸にチェック（22px）、タイトル15px、補足「仕事・3日で完了」／「その日に完了」。
  - やらない：`--text-sub` の白抜きの丸に短い横線、タイトルは `--text-sub`（打ち消し線なし）、補足「家・やらない」。
  - 右に「戻す」（44pxの押せる範囲、14px/600、`--action`）。
  - 行をタップするとその場で開いて、元の発言とメモした日時を見せる（編集シートは開かない）。
- 「戻す」：確認なし。行が畳まれ（150ms）、「戻した」＋「元に戻す」のトーストを5秒。既存の送信待ちの列（`{kind:"status", status:"open"}`）を使い、電波がなくても動く。「元に戻す」は元の状態と**元の完了日時**で戻す（日付の場所が変わらない）。まとめの数字も画面上ですぐ直す。
- 長い履歴：50件ずつ、終わった日時の新しい順（同時刻は id）。最後の600px手前で自動で次を読む。予備のボタン「もっと前を見る」、失敗時「読み込めなかった。もう一度」、最後は「ここまで」。最初のページとまとめは端末に保存し、開いた瞬間に表示してから裏で更新。初回だけ骨組みの行を3つ出す（スピナーなし）。

## 5. データとAPI
- `memos.dropped_at timestamptz null` を追加。既存の行は、その memo の最新の `events`（kind 'dropped'）の時刻、なければ `created_at` で埋める。
- `setStatus`：done → `doneAt=now`, `droppedAt=null`／dropped → `droppedAt=now`, `doneAt=null`／open → 両方 null。`sortKey` は変えない。期限切れのピンは復活させない。
- `PATCH /api/memos/:id` は `status` が done/dropped のとき任意の `closedAt`（過去の時刻だけ有効）を受け付け、その時刻を done_at／dropped_at に入れる（「元に戻す」用）。
- 終わった日時 `closedAt = coalesce(done_at, dropped_at)`。索引 `(coalesce(done_at, dropped_at) desc, id desc) where status <> 'open'`。検索は ILIKE。
- `GET /api/history?cursor=&q=&kind=all|done|dropped&limit=50` → `{ items: HistoryItem[], nextCursor: string|null, stats?: WeekStats }`。`stats` は cursor と q がないときだけ付ける。未ログインは401。
  - `HistoryItem = { id, title, rawText, category, status: "done"|"dropped", closedAt, createdAt }`
  - `WeekStats = { weekStart, done, dropped, lastWeekDone, byCategory: {name, done}[], medianDaysToDone: number|null }`（`done_at` の Tokyo 週で集計）
  - cursor は `closedAt|id` の base64。

## 作らないもの
- AIによる傾向の分析（Plan 4）
- 履歴画面からの編集（戻すだけ）

## 6. パスキー（Face ID / Touch ID）でのログイン（本人の希望で追加）
- 方式：WebAuthn のパスキー。ライブラリは `@simplewebauthn/server` と `@simplewebauthn/browser`（暗号の自作はしない）。パスワードでのログインは予備として残す。
- 保存：`passkeys` テーブル（`id` = credential ID の base64url・主キー、`public_key` base64url テキスト、`counter` int、`transports` カンマ区切りテキスト、`name` テキスト、`created_at`、`last_used_at`）。
- チャレンジ：DBに置かず、`SESSION_SECRET` で署名した5分間有効の HttpOnly Cookie（`pk_chal`）に入れる。使ったら消す。
- RP：RP ID は環境変数 `APP_ORIGIN`（例 `https://atodeyaro-memo.vercel.app`）のホスト名。未設定ならリクエストの Origin（開発・テスト用）。RP名は「あとでやろメモ」。userVerification は required、residentKey は required（ユーザー名なしで選べるように）。
- API：
  - `POST /api/passkeys/register/options`（ログイン済みのみ）→ 登録オプション。既存のパスキーは excludeCredentials に入れる。
  - `POST /api/passkeys/register/verify`（ログイン済みのみ）→ 保存して `{ok:true}`。
  - `POST /api/passkeys/login/options`（未ログインでも可）→ 認証オプション（allowCredentials は空＝端末に任せる）。
  - `POST /api/passkeys/login/verify` → 成功ならパスワードと同じ `session` Cookie を発行、counter と last_used_at を更新。失敗は401。
- ログイン画面：`PublicKeyCredential` が使えるときだけ「Face IDで入る」（主ボタン、Mac では「Touch IDで入る」でなく共通の「パスキーで入る」を出す判断は実装時に。文言は端末判定せず「Face ID / Touch ID で入る」でもよい）を一番上に置き、その下に「パスワードで入る」を開く形にする。パスワード欄は `autocomplete="current-password webauthn"` とし、iPhone のキーボード上にパスキーの候補が出るようにする（conditional UI）。キャンセルされたら何も表示しない。失敗したら「うまくいかなかった。パスワードで入って」。
- 登録の導線：パスワードでログインした直後、ホームの上に1回だけ「次からFace IDで入れるようにする？」（「する」「あとで」）。「…」メニューにも「Face IDを登録」。登録できたら「登録した。次からFace IDで入れる」。
- 削除や複数端末の管理画面は今回は作らない（設定画面と一緒に Plan 4）。
