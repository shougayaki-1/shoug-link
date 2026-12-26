# #22 CLI の隔離検証

基点 66be646。Node 24.12.0、pnpm 10.34.10、macOS。コマンドと非公開設定の扱いは [CLI README](../../apps/cli/README.md) に記載した。

## 実測した範囲

- `pnpm install --frozen-lockfile --ignore-scripts` と `pnpm check`。型検査・ビルド・119件成功（CLI 12件）。CLI 単独で再実行する場合も、先にルートで `pnpm build` して管理 Worker の試験用成果物を用意する。
- 実エントリーポイントを一時ホームで起動し、ヘルプ、引数の秘匿と未設定時の拒否を確認。メインの CLI パーサーから SDK、署名検証付き Hono、メモリー SQLite に接続して作成、同一キー再送、検索、一覧の続きを確認。版競合、停止、編集、削除、復元、再開、複製、権限取り消しを検査。コピーの入出力と失敗時の結果保持は合成アダプターで試験した。
- 実ファイルの PNG と SVG を生成し、画素を jsQR で復号して短縮URLとの一致を検査。既存ファイルの上書きを拒否。
- 127.0.0.1 の動的ポートに HTTP でコールバック。合成ブラウザーと合成認可サーバーで state、issuer 混用、重複 code、拒否、S256、両要求の resource、401 の再送・更新・失効を確認。ストアはメモリー実装。ローカルの排他ファイルで同時実行と失敗時の解放を確認。独立レビューで指摘された破損資格情報からの復旧を追加し、OS の読取失敗で削除されないことを確認した。

- #43 の `313761f` と統合し、SDK と同じ検証を取得時・秘密ストアの再読込時・更新時に使用。合成の `oauth:` 付きトークンを使ったログインから更新、再送、失効までをローカルで確認した。空の本体や未知の接頭辞を含む更新応答では、以前の資格情報を保持し、リソースに要求を送信しない。

## 未検証と次の条件

専用の本人限定 Staging Access アプリ、登録済み公開クライアント、許可されたループバック、resource、トークン更新と失効が #2 で確認できるまで実接続しない。MCP の試験結果は流用しない。実ブラウザー、OS の秘密管理（Linux は Secret Service を明示）、実クリップボード、実 Access・D1、Windows・Linux の実操作は未検証。動的クライアント登録、whoami、統計、インポート等は未実装。公開配布、権限変更、秘密の登録、実サービスへの送信は行っていない。

参照した一次資料は [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)、[Access の認可手順と S256 の注意点](https://developers.cloudflare.com/cloudflare-one/access-controls/authenticate-agents/)、[ネイティブアプリのループバック](https://www.rfc-editor.org/rfc/rfc8252#section-7.3)、[リソース指定](https://www.rfc-editor.org/rfc/rfc8707)、[Commander](https://github.com/tj/commander.js)、[OS ストア用バインディング](https://github.com/Brooooooklyn/keyring-node)、[uqr](https://github.com/unjs/uqr)。Context7 で Node、Commander、Cloudflare、Zod、uqr を照合。OS ストアの Node バインディングは Context7 に一致する登録が見つからず、固定パッケージの README と型宣言および上流資料を確認。
