# shoug-link CLI（#22・Staging専用）

`pnpm install --frozen-lockfile --ignore-scripts` と `pnpm build` をリポジトリ直下で実行します。Node 24.12.0、pnpm 10.34.10 を使用します。公開配布や `sl` エイリアスは設定しません。以下のヘルプ表示にはアカウントも設定も不要です。

```sh
node apps/cli/bin/shoug-link.mjs --help
node apps/cli/bin/shoug-link.mjs create --help
```

## 接続条件

初期状態では接続できません。#2 の専用クライアント検証・承認後に、管理者が照合した公開メタデータだけをユーザーのホームにある `.shoug-link/client.json` に用意します。既存の MCP 用クライアントや資格情報は使えません。POSIX ではディレクトリとファイルは本人所有とし、他ユーザーへの書き込みを許可しません。Windows は本人専用のプロファイルと ACL を使用します。設定はリポジトリに置かないでください。

| フィールド | 条件 |
|---|---|
| issuer | Access チームの HTTPS オリジン |
| resource | Staging 管理ホストの HTTPS オリジンまたはその /api/v1。Access が確認した正規値を指定 |
| clientId | 事前登録済みの公開クライアント ID |
| authorizationEndpoint、tokenEndpoint | issuer と同じオリジンの認可・交換エンドポイント |
| revocationEndpoint | 対応を確認できた場合のみ。同じオリジン |
| loopbackPort | 省略時は空きポート。固定の場合は 1024〜65535。許可するリダイレクトは http://127.0.0.1 の当該ポートの /oauth/callback のみ |

`login` は OS ブラウザーを起動し、同じ端末で最大2分間待ちます。資格情報は macOS Keychain、Windows Credential Manager、Linux Secret Service のいずれかに保存します。保存できない場合は処理を止めます。設定を変更する前に旧設定で `logout` してください。失効を確認できない場合は端末からの削除後にも失敗を通知します。必要なら管理画面で失効を確認してください。

同じ設定の同時使用は空の `.shoug-link/session.lock` で排他します。異常終了後に残った場合は、ほかの CLI が実行中でないことを確認してから、その空ファイルのみを取り除いてください。資格情報をコマンド引数、環境変数、ファイルに渡す方法は提供しません。

## 承認済みの隔離環境での使い方

下記の `shoug-link` は `node apps/cli/bin/shoug-link.mjs` と読み替えてください。ID は短縮名ではなく内部 UUID を指定します。URL に非公開情報が含まれる場合はシェル履歴を避け、`create --stdin` に1行だけ渡します。

```sh
shoug-link login
shoug-link create https://example.test/page --title 参考資料 --copy
shoug-link search 参考資料 --limit 10 --json
shoug-link get "$id" --json
shoug-link qr "$id" --output ./code.png
shoug-link pause "$id" --if-match "$etag"
shoug-link logout
```

- 一覧は1ページずつ取得します。続きは同じ絞り込み条件と `--cursor` で取得します。標準出力は結果、標準エラーは診断です。リダイレクト先の全文は出力しません。タイトル、短縮URL、ID等は私的な結果として扱ってください。
- 既存リンクへの操作は `get` の ETag を二重引用符ごと `--if-match` に渡します。再公開、削除、復元、複製には `--confirm` も必要です。古い版の場合は再取得して変更内容を判断してください。複製は新規の公開URLになります。
- 通信結果が不明な場合は、24時間以内に同じ入力・ETag と表示された `--request-id` で再試行します。処理開始前に自分で UUIDv4 を用意して指定することもできます。期限を越えた場合は先に一覧を確認してください。
- 終了コードは成功 0、接続・認証・操作失敗 1、入力エラー 2、結果取得済みでコピーのみ失敗 3 です。3 の場合は作成を繰り返さず、出力された短縮URLを利用してください。
- QR は取得した短縮URLをローカルで PNG または SVG に変換します。既存の出力先は上書きしません。コピーには macOS の pbcopy、Windows の clip.exe、Linux の wl-copy または xclip を使います。
