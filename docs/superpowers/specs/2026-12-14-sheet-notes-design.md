# 詳細シートの作り直しと「付け足す・言い直す」設計

- 日付: 2026-12-14 / 状態: 承認済み（本人「おすすめで」。デザインは Fable）
- 背景: 本人の指摘「ボタンが乱立して見づらい」「タイトルの再編集（話して直す）が無い」。自動ロックで吹き込みが途切れたメモを後から補う手段も必要。

## 1. シートの構成（上から）
1. タイトル：その場で編集（フォーカスまで枠なし）。手で直したタイトルは、フォーカス中だけ下に「自分で決めた ・ AIに任せる」。
2. スレッド：元の発言（既存の引用スタイル、3px `--line` の左線）＋メタ行（日時・場所）、その下に付け足しを同じスタイルで積む（メタ「12/13(土) 9:40 付け足し」）。付け足しは読み取り専用（間違いは次の付け足しで言い直す）。3件以上は最新2件＋「前の{n}件も見る」。あいまいな言葉の質問（clarifyQuestion）は `--ai`/600 でスレッドの最後の行。
3. 入力欄：自動で伸びる textarea（最小44px、最大約5行、角丸14、`--surface`、1px `--line`、16px、`enterKeyHint="send"`）、placeholder「付け足す・言い直す…」。文字があるときだけ44pxの送信ボタン（`--action`）。Enter は改行（送るのはボタンだけ）。マイクボタンは置かない（キーボードのマイク）。送る前の下書きはメモごとに localStorage（`atodeyaro:note-draft:v1:<id>`、try/catch）。
4. 状態行（入力欄の下、`aria-live="polite"`）：
   - 送信中：付け足しを60%で仮表示、入力欄を空に、送信ボタン無効。
   - 保存済み・整理中：「整理し直してる…」（`--ai`）。AIが変えうる行（手で直していない行）の値を50%に。
   - 完了：「整理し直した」を4秒。変わった値（タイトル・行）を1.5秒 `--ai` 12% で光らせる（動きを減らす設定では光らせない）。何も変わらなければ「メモに足した。内容はそのまま」。手で直した項目があれば「整理し直した。{締め切り}は自分で決めたまま」＋「AIに任せる」。
   - AI失敗：付け足しは残す。「足したけど整理し直せなかった」＋「もう一度」。
   - 送信失敗：文字を入力欄に残し、既存の editFailed。
   - 送信後、`GET /api/memos/:id` を1.5秒ごと最大約20秒ポーリング。
5. 項目カード（`--surface`、角丸14、行間 `--line`、各行48px、左ラベル `--text-sub` 15px、右の値 `--text` 16px/600、`›`）：締め切り／作業量／分類。行タップでその場で開く（同時に1つ）。チップは開いた行の中だけ。選ぶと保存して閉じる。
   - 締め切り：ネイティブ日付入力＋（締め切りがあるときだけ）文字ボタン「なしにする」。値は締め切りがあるときだけ `--deadline`、なしは「なし」を `--text-sub`。
   - 作業量：6チップ（3×2、各44px）。分類：4チップ1列。
   - 手で直した行は値の前に6pxの `--text-sub` の点（aria「自分で決めた」）。開いた行の最後に「自分で決めた ・ AIに任せる」（13px、`--ai` の文字ボタン、押せる高さ44px）。
6. 順位の行：`--text-sub` 14px で理由、右に枠なしの44×44の「↑」「↓」（aria 上げる／下げる）。
7. 下段：「完了」全幅の主ボタン（52px、`--action`）、右に52×52の「…」（`--surface`、角丸14）→ 既存のメニューの見た目で「やらない」「ピンを外す」（ピンがあるときだけ）。
- いつも見える枠付きの部品は3つ（入力欄・完了・…）。

## 2. 文言（ja.ts に追加）
noteLabel「付け足す・言い直す」/ notePlaceholder「付け足す・言い直す…」/ noteMeta「付け足し」/ noteOlder(n)「前の{n}件も見る」/ reorganizing「整理し直してる…」/ reorganized「整理し直した」/ reorganizedSame「メモに足した。内容はそのまま」/ reorganizedKept(field)「整理し直した。{field}は自分で決めたまま」/ reorganizeFailed「足したけど整理し直せなかった」/ reorganizeRetry「もう一度」/ noteTooLong「長すぎて送れない。分けて送って」/ handEdited「自分で決めた」/ leaveToAi「AIに任せる」/ deadlineNone・effortNone「なし」/ clearDeadline「なしにする」/ moreActions(aria)「そのほか」。

## 3. データとAPI
- `memo_notes`：`id uuid pk`, `memo_id uuid fk`, `text text not null`（1〜4000字）, `created_at timestamptz default now()`, `idempotency_key text unique`。1回のINSERT。rawText は変えない。
- `memos.organize_requested_at timestamptz null` を追加。
- `POST /api/memos/:id/notes` `{text, idempotencyKey}` → `{memo, notes}`。挿入し、1回のUPDATEで `organize_attempts = 0`, `organize_requested_at = now` にして、`scheduleAfterResponse(organizeAfterCreate(id))`。同じキーの再送は今の状態を返すだけ（再整理しない）。
- `GET /api/memos/:id` → `{memo, notes}`。
- `PATCH /api/memos/:id` に `release: EditableField[]`：該当を `userEdited` から外し、同じく再整理を仕掛ける。
- `POST /api/memos/:id/organize`：「もう一度」用。attempts を0に戻して再整理を仕掛ける。
- `MemoDTO` に `userEdited`、`reorganizing`（= `organize_requested_at > coalesce(organized_at, 'epoch')`）、`reorganizeFailed`（= reorganizing かつ attempts ≥ 3）、`noteCount`。付け足しの本文は単体GETだけで返す。
- 再整理では `organize_status` を `pending` にしない（一覧の「整理中」表示や理由の非表示を避ける）。失敗しても `done` のメモは `done` のまま。
- 競合：整理中に付け足しが来た場合に備え、`organizeMemo` は読んだときの `organize_requested_at` を `organized_at` に書く（または最終UPDATEの条件に `organize_requested_at` 不変を足す）。その場合でも「要整理」のまま残り、一覧の再試行か整理後の再取得で拾われる。
- `retryStaleOrganize` は「要整理（reorganizing）かつ attempts < 3 かつ有効な lease なし」も拾う。
- 整理の入力に `notes: {text, createdAt}[]` を足す。指示文：後の付け足しが前の内容より優先。付け足しの中の相対日付（「明日」など）はその付け足しの日時を基準にする。手で直した項目を守る既存の仕組みはそのまま。
- 付け足しは電波がないとき送らない（下書きを残す）。送信待ちの列には入れない。
