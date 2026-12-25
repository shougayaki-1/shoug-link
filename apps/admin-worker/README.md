# 管理API Workers側（#6、Draft）

- `POST /api/v1/links`: 認可を通った `destinationUrl` を短縮リンクとして保存します。省略時は確認済み既定ドメイン、指定時は確認済みドメインのみ選択します。`Idempotency-Key` が必須で、同じ主体・操作・正規化済み入力は24時間以内に元の応答を返します。予約・履歴・監査・Outbox・冪等記録はCoreの同じバッチです。宛先は冪等記録に複製しません。
- `GET /api/v1/links/:id`: 別個の閲覧権限を持つ所有者だけが、保存された1件を読み戻せます。作成・取得は `Cache-Control: no-store` と改訂版の強いETagを返します。HonoルートとOpenAPI 3.1の作成入力は同じZod定義です。エラーは先行するadmin-contractの型と互換です。
- 入口は外部用のBearer経路だけです。Cloudflare Accessで受け付ける不透明トークンと、Workerが独立検証するアプリJWTを区別します。Workerの `ctx.access.aud` も固定のAdmin audienceに一致しなければ拒否します。署名鍵は固定の設定済みAccessチームからのみ取得し、設定済みAdminオリジン・発行元・単一のAdmin audience・有効期限を検証します。署名済みの `sub` は設定済みの単一所有者 (`ACCESS_OWNER_SUBJECT`) に固定し、Coreの有効な `owner` と操作別権限も照合します。認証情報をクエリや本文では受け取りません。Cookieを使う内部API、Service Token、MCPからの呼出しは未接続です。
- 未設定・既定OFFです。この変更はCloudflareルート、環境値、シークレット、アカウント、DB割当、初期権限を作成しません。権限migrationにも初期値はありません。#2でAdmin本人の発行元・audience・subject・失効、プレビュー迂回防止、OIDCのみの許可方針、資格情報を分離したデプロイを実証し、別途承認を得るまでは有効化しません。2026年11月時点の[公式仕様](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#ctxaccess-limitations)上、Static AssetsのRouter経由とService Bindingでは `ctx.access` が引き継がれません。#2でAdmin APIがAccessを経て直接Workerを起動できる構成を確認するまでは停止し、ヘッダーによる代替は採用しません。Workerが試験なしでOAuthトークンの失効を検出できるとはみなしません。

## 検証

`pnpm check` で、Hono実リクエスト → 合成鍵による署名検証 → メモリーSQLiteのCoreトランザクション → 読戻しを検証します。合成鍵・ドメイン・架空データのみ。JOSEのローカルキー取得はテスト用関数としてテストから注入しており、HTTP入力では選べません。通常Workerは設定済みAccessチームのJWKS以外を使いません。

残作業: 一覧・編集・削除・復元のHTTP経路、If-Match 412/428、TypeScript SDK、Cookie＋CSRF内部ルートとUIの接続。リクエスト制限・実D1・隔離Access経路はリリース前に別途確認します。これは#6の完了ではありません。

一次資料: [Access JWTの検証](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)、[D1のbatch](https://developers.cloudflare.com/d1/worker-api/d1-database/)、[Honoルートのテスト](https://hono.dev/docs/guides/testing)。
