# あとでやろメモ

[![test](https://github.com/Haradasn/atodeyaro-memo/actions/workflows/test.yml/badge.svg)](https://github.com/Haradasn/atodeyaro-memo/actions/workflows/test.yml)

思いついたことを音声や文字で素早く書き留め、あとで見返して片づけるための個人用のメモ・ToDo アプリです。
Next.js の PWA として動き、iPhone のショートカットから音声を送って保存します。

<img src="docs/images/home.png" alt="優先順に並んだメモの一覧。上位3つが「今日の3つ」として表示される" width="360">

（画面の内容は架空のものです）

## 解決したいこと

- **「このメモなんだっけ？」をなくす**: 「あれ」「例の件」のようなメモを、AIが意味の通るタイトルに直します。分からないところは夜の総括で質問します。
- **何から手を付けるか迷わない**: 締め切りと作業量をもとに並べ、そう並べた理由も1行で見せます。順番は手で直せます。
- **入力の手間を増やさない**: 入力するときに分類や期限を選ばせません。整理は保存したあとにAIが行います。

背景と設計の判断は[設計書](docs/superpowers/specs/2026-12-13-atodeyaro-memo-design.md)と、[Qiitaの記事](https://qiita.com/Haradasn/items/9f4a50947a0fbe0a7eaa)に書いています。

## 技術

Next.js / React / TypeScript / Postgres（Neon）+ Drizzle ORM / Claude API / Web Push / パスキー（WebAuthn）/ Vitest・Playwright

- **保存とAIの整理を分離**: 保存はAIを待ちません。AIが失敗してもメモは残ります。
- **二重登録の防止**: 通信が切れて再送しても、同じキーのメモは1件だけになります。
- **テスト**: 単体テストはメモリ上のPostgres（PGlite）で動き、外部のDBやAPIキーは要りません。

## デプロイ

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/Haradasn/atodeyaro-memo&env=DATABASE_URL,APP_PASSWORD,SESSION_SECRET,API_TOKEN,CRON_SECRET,VAPID_PUBLIC_KEY,VAPID_PRIVATE_KEY)

ボタンから Vercel にプロジェクトを作るときに、下の環境変数の入力を求められます。

### 環境変数

| 名前 | 内容 |
| --- | --- |
| `DATABASE_URL` | Postgres の接続文字列。本番は Neon を使います。ローカルで試すだけなら `pglite:memory`（メモリ上の一時的なDB。再起動すると消えます） |
| `APP_PASSWORD` | Web 画面にログインするときのパスワード。16文字以上 |
| `SESSION_SECRET` | ログインの Cookie に署名する秘密の文字列。32文字以上のランダムな値を使います |
| `API_TOKEN` | ショートカットから API を呼ぶための Bearer トークン。32文字以上（短いと使えません） |
| `CRON_SECRET` | 15分ごとの定時実行（`/api/cron/tick`）を守る Bearer トークン。32文字以上。Vercel の Schedules はこれを自動で付けて呼びます |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | 通知（Web Push）の鍵。`npx web-push generate-vapid-keys` で作ります。未設定なら通知だけが動きません。鍵を変えると、各端末で「設定」の「オンにする」をやり直します |
| `VAPID_SUBJECT` | 任意。通知サービスへの連絡先（`mailto:you@example.com` か https の URL）。省略すると `APP_ORIGIN` を使います |
| `APP_ORIGIN` | 公開URLのオリジン（例 `https://atodeyaro-memo.vercel.app`）。Face ID / Touch ID（パスキー）でのログインに使います。**本番では必須**（未設定だとパスキーの API は 500 を返します）。ドメインを変えると登録済みのパスキーは使えなくなります |

- パスワードとトークンは自分で考えず、パスワードマネージャーや `openssl rand -base64 32` で作った値を使ってください。パスワードは1つを共有して公開のネットに出すので、短い値は総当たりで破られます。次の長さに足りないと、ログインは 500 で断られ、サーバーのログに理由が出ます。
  - `APP_PASSWORD`: 16文字以上
  - `SESSION_SECRET`、`API_TOKEN`: 32文字以上
- Vercel の Firewall で `POST /api/login` に回数制限（レート制限）のルールを入れることをおすすめします。
- ログインを全て無効にするには `SESSION_SECRET` を別の値に変えます。変えると、既存の Cookie はすべて使えなくなり、登録済みのパスキー（Face ID / Touch ID）も使えなくなります（パスワードで入って登録し直します）。
- アプリ内の「ログアウト」は、いま使っている端末のログインを消すだけです。ほかの端末のログインは残ります（全端末のログインとパスキーを無効にするのは上の `SESSION_SECRET` の変更）。
- `API_TOKEN` を変えたら、ショートカットに入れた値も書き換えてください。

### Neon の用意

1. Vercel のプロジェクトで Marketplace から Neon を追加する（または neon.tech でデータベースを作る）。
2. 接続文字列を `DATABASE_URL` に設定する。
3. テーブルを作る。手元で次を実行します。

   ```bash
   DATABASE_URL='postgres://...' npm run db:migrate
   ```

## ローカルで動かす

```bash
npm install
cp .env.example .env.local   # DATABASE_URL=pglite:memory のままでも動きます
npm run dev
```

## ホーム画面への追加（iPhone）

ログインの Cookie は HTTPS でだけ送られるので、デプロイした HTTPS の URL を Safari で開いてください。

1. Safari で `{BASE_URL}` を開き、`APP_PASSWORD` でログインする。
2. 共有ボタン → 「ホーム画面に追加」。
3. ホーム画面のアイコンから開く。

## 通知と夜の総括

- 朝（既定 7:30）に今日の3つ、夜（既定 23:00）に夜の総括、締め切りのあるメモは作業量から逆算した日の昼にリマインドが届きます。合わせて1日3回まで（既定。翌朝では間に合わないリマインドだけは超えても送ります）。朝と夜の時刻（15分きざみ）と1日の上限（2〜5回）は、メニューの「設定」で変えられます。
- iPhone では、ホーム画面に追加したアプリを開き、ホームのカードか「設定」の「オンにする」から許可します（Safari のタブからは受け取れません）。「設定」の「テスト通知」で届くか確かめられます。
- 夜の総括はメニューの「夜の総括」からいつでも開けます。

### 定時実行

`vercel.json` の `schedules`（`notify-tick`）で、Vercel が15分ごとに `GET /api/cron/tick` を呼びます。実行の履歴はダッシュボードの **Schedules** か `vercel schedules executions list notify-tick` で見られます。Preview では既定で止まっています。
Vercel 以外で動かすときは、外部のサービスから同じ URL を15分ごとに呼んでください。例（GitHub Actions、リポジトリの Secrets に `BASE_URL` と `CRON_SECRET` を入れる）：

```yaml
on:
  schedule: [{ cron: "*/15 * * * *" }]
jobs:
  tick:
    runs-on: ubuntu-latest
    steps:
      - run: curl -fsS -H "Authorization: Bearer ${{ secrets.CRON_SECRET }}" "${{ secrets.BASE_URL }}/api/cron/tick"
```

時刻はすべて日本時間です。朝と夜の通知は、予定の時刻から3時間以内の実行で届かなかった分を取り戻します。

## 設定とデータの書き出し

- メニューの「設定」で、通知、Face ID / Touch ID（パスキー）の登録と削除、ログアウトができます。
- 「データを書き出す」で、メモ、付け足し、操作の記録、質問と答え、設定を1つの JSON ファイルにして保存できます。パスキーと通知の登録情報は入りません。

## ショートカット

iPhone のショートカットから音声を送る手順は [docs/shortcut.md](docs/shortcut.md) にあります。
送る前に端末内の未送信ファイルへ書き、最後に同じキーで再送して消します。通信がなくても吹き込みは残り、次に使ったときに送られます。

## 性能

- 目標: `POST /api/memos` の応答時間が p95 で 500ms 以内
- 計測方法: `BASE_URL=https://... API_TOKEN=... npx tsx scripts/measure-capture.ts`（20回送信し、作ったメモは `dropped` にして片づけます）
- 結果: 計測待ち（デプロイ後に計測して記録します）

## スクリプト

| コマンド | 内容 |
| --- | --- |
| `npm run dev` | 開発サーバー |
| `npm run build` | 本番ビルド |
| `npm test` | 単体テスト |
| `npm run e2e` | ブラウザでのテスト |
| `npm run db:generate` | マイグレーションの生成 |
| `npm run db:migrate` | マイグレーションの適用 |

## ライセンス

[MIT](LICENSE)
