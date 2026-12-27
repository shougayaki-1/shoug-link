# #8 配備前のビルド検証

2026-12-26。新しい checkout で Node 24.12.0、pnpm 10.34.10、OpenSSL 3 を使用。検証を再現する手順は以下の通り。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm --filter @shoug-link/admin-web exec playwright install --with-deps chromium
pnpm --filter @shoug-link/admin-web test:browser
pnpm build:evidence
```

CI の Workspace check は Chromium の合成セッション、ローカル HTTPS と SQLite による操作試験が成功した後に JSON を出力する。GitHub Actions では checkout した HEAD と GITHUB_SHA の一致を確認する。pull_request の検証対象は通常マージ用コミットのため、リリース候補の確定後にその SHA で再ビルド・再確認する。

各ディレクトリ内を名前順に深さ優先で列挙し、リポジトリ相対パスとファイル内容の SHA-256 の組を JSON 配列にしてハッシュ化する。統合後の対象は Web 静的ファイル、Admin・Redirect・Jobs・MCP のコンパイル結果、Access、外部取得ポリシー、Webhook、管理契約、Core と Analytics の DB パッケージ、両 DB の移行 SQL、ロックファイル。Core 0016 と Analytics 0001 は別系列で、各系列の 0001 からの連番を検査する。ログへの出力はコミット、バージョン、件数とダイジェストのみ。ローカルで合成 Git リポジトリを使い、再実行の安定性、同サイズの JS 変更検知、SHA 不一致・未コミット変更・エントリ欠落・成果物内のシンボリックリンクの拒否を確認。

任意の Web 埋め込みを試す前の新しい checkout で集計する。生成済みの追加ファイルも集計される。PR の [マージ用コミット](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request) と先端の SHA、ビルド環境、入力ダイジェストは分けて記録する。ネイティブアプリや CLI の配布物は集計外。

ビルド入力の照合範囲は上記に限定する。依存をバンドルした Worker 配備物、Cloudflare の版 ID、実環境の設定は未取得。ジョブ自身が生成するログには承認権限がない。#2 と #3 の実環境検証後も、信頼ルートでの最終成果物の検証、Staging スモーク、復元実証、互換ロールバック確認、初回公開の所有者承認を要する。

参照資料: [GitHub Actions の変数](https://docs.github.com/en/actions/reference/workflows-and-actions/variables)、[Playwright CI](https://playwright.dev/docs/ci)、[Node.js 24 crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html)。
