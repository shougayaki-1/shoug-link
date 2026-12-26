# 正式StagingのCore接続準備（#3・#8、2026-12-26）

## マイグレーションの照合

公開コミット e20da442 と 24fd733 の packages/core-db/migrations は同じ Git tree
`1c0baea33b99dcdee2d53a4a6c3482325de50732`。0001〜0005 の差分は0件。
リリース前に対象コミットと移行journalを照合し、適用済みの移行は再実行しない。
実環境の受入記録は非公開で管理する。

#3 の検証項目は隔離D1での同時予約、ゼロ行更新の副作用、100並行の上限、負荷・共有枠、復旧後の予約と使用数の整合。正式Coreで負荷試験や復元を行わない。

## 非公開の設定生成

固定依存で pnpm build 後、ローカルで照合済みの SL_STAGING_ACCOUNT_ID、SL_STAGING_CORE_ID、SL_STAGING_CORE_NAME を環境に設定して pnpm staging:prepare を実行。生成先は毎回新規の private/staging-*。admin.json と redirect.json はコミット対象外。生成処理は識別子の形式のみ検査するため、対象アカウントと既存Coreの一致は非公開の承認記録と照合する。生成物をリポジトリ外へ移動すると相対エントリが変わる。

既存のローカルPoC用 Wrangler 4.63.0 で各ファイルを `wrangler deploy --dry-run --config <生成ファイル>` に渡し、合成IDで両バンドルと CORE_DB を確認。Admin APIとWeb APIは既定OFF。workers.dev・プレビューは無効。ルート、静的アセット、既存PoC、MCPへの割当は含まない。手順はここまでで停止。実配備、実Worker経由のDBアクセスは未実施。

## 承認後に必要な構成

1. 専用の shoug-link-admin-dev と shoug-link-redirect-dev を所有者の承認下で新規作成する。既存サービスと名前が衝突した場合は停止。作成後は各対象だけの Workers Editor を使用。既存D1へのバインドだけなら追加のD1 API権限は不要。Worker内部からはDB全体へアクセスできるため、Redirectは読取専用コードをレビューする。ドメイン接続の追加・変更には対象ゾーンの Workers Routes Write も必要。DNS・Access変更は別承認。[Workers権限](https://developers.cloudflare.com/workers/authorization/workers/) / [D1設定](https://developers.cloudflare.com/d1/get-started/)
2. Admin は link-dev の外部 /api/v1 と内部 /internal/api で別々の本人限定Accessアプリを使用。ADMIN_ORIGIN、ACCESS_ISSUER、ACCESS_AUDIENCE、WEB_ACCESS_AUDIENCE、固定の ACCESS_OWNER_SUBJECT を照合。WEB_CSRF_SECRET は独立した32バイト乱数の小文字hexをSecretとして設定。Access経由の直接起動・署名・別audience拒否・Cookie一致・CSRF・失効を試験し、対象経路の ADMIN_API_ENABLED または WEB_API_ENABLED は個別承認下でのみ true にする。静的アセット併設では ctx.access が届かないので、同一オリジンのパス別ルーティングを先に実証する。[Accessの制約](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#ctxaccess-limitations)
3. 新規環境では別途承認の上で固定issuer・subjectに対応する有効ownerと必要な principal_permissions、検証済み s-dev のactiveかつ既定のdomainが必要。最小の作成・参照試験は links:create と links:read。編集、削除、復元、分類作成は各権限を追加。合成リンクのみでAdminから公開GET/HEAD、停止、再読込を確認。予約は恒久保持されるため試験用slugを事前決定する。
4. #2・#29 は隔離MCPの試験記録を参照。固定subject、別audience、更新・失効、PKCEとresourceの実送信、証明書更新、隔離資源撤去を別途確認する。#8 は正式ホスト、信頼済み配備経路、監視・復旧・ロールバックと初回公開承認が残る。

## 通常APIの有効化前に行う本人照合

Stagingの管理Workerには、本人確認済みの非公開記録と署名済みの主体が一致する場合だけ空の204を返す経路がある。初回の主体登録や権限付与は行わない。生成設定では無効。承認後の検証では次の条件を満たす。

- `ADMIN_ORIGIN=https://link-dev.shoug.org`、`ADMIN_API_ENABLED=false`、`WEB_API_ENABLED=false` のまま、上記の固定issuer・本人subject・異なる2つのaudienceを設定。検証中だけ `STAGING_IDENTITY_CHECK_ENABLED=true` とする。照合にDBバインディングとCSRF秘密値は不要。
- 外部は `GET /api/v1/identity-check` に本人のBearer資格情報を使用。Webは同じオリジンのページから `GET /internal/api/identity-check` に `X-Shoug-Web: 1` とブラウザーのCookieを送る。クエリは付けない。各AccessアプリからWorkerを直接起動し、プラットフォームのaudience、署名、期限、アプリ種別と固定主体を照合。Webでは単一の認証Cookieとアサーションの完全一致も要求する。
- どちらも応答本文は空で `Cache-Control: no-store`。試験記録は条件別の成否のみを残し、資格情報、Cookie、アサーション、主体を共有しない。両経路の照合後は専用変数を無効に戻す。通常APIの承認、DB内の認可、CSRF、OAuth更新・失効は独立して確認する。

ローカルでは `apps/admin-worker/test/identity-check.test.mjs` でWorker入口から合成鍵とローカルのJWKS応答を使い、成功、設定・経路・資格情報の不一致、署名鍵取得失敗、DBバインディングへの非アクセスを確認。実Access経由のCookie転送と `ctx.access` 到達は未検証。

ブラウザーのアドレス欄からは同条件の `GET /identity-check` を使う。最上位のドキュメント遷移、Web用の署名、本人識別子、Cookie、Accessの照合に成功したときだけ、固定の確認文を表示する。通常APIは無効のままでDBには接続しない。本人情報を返さず、スクリプトも実行しない。

外部クライアントとWorkerは[Managed OAuthのトークン形式](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/#token-format)にある `oauth:` 接頭辞を扱う。クライアントは資格情報を分解しない。APIルートの401に含まれるメタデータURLを検証し、要求先と同じオリジンの保護リソース情報、固定の認可サーバー、PKCE S256を照合する。リクエストごとにメタデータのパスが異なり得るため、リソースの基点で検証する。

## 認証を維持した管理画面の配信

通常のビルド後に `VITE_WEB_API_ENABLED=true pnpm --filter @shoug-link/admin-web run build`、続いて `node apps/admin-worker/scripts/embed-web.mjs` を実行すると、Webの配信を含む `apps/admin-worker/dist/direct-entry.js` ができる。初期設定のAPI専用入口は変わらない。採用時は生成した非公開Admin設定の `main` だけを `../../apps/admin-worker/dist/direct-entry.js` に変更し、Wranglerのドライランで検査する。Webをビルドし直すたびに再生成する。出力の追加・差し替え・シンボリックリンクは検査対象。

Workerが同一オリジンでHTML・スクリプト・アイコンを直接返す。各ファイルにWeb用AccessとDBの有効な `links:read` が必要。管理画面は保存禁止とし、Service Workerの登録を拒否する。WebとWorkerの起動時にZodの動的コンパイルを無効化し、CSPのスクリプト制限を保つ。合成鍵・ローカルHTTPS・SQLiteによるChromium試験は、1280pxと320pxでCookie、CSRF、CSP、作成、GET・HEADの転送と停止後の410、権限失効後のHTML拒否を検査する。物理端末や実Accessの認証は別試験。

## 初期登録の整合性

`prepareStagingSeed` は確認済みの主体と既定ドメインに対するバインド済み文を組み立てる。配備や実行は行わない。承認対象・本人の署名・ホストのTLSを別途検証してから、全件を1回のD1バッチに渡す。移行履歴、全テーブルの空状態、権限3件と登録後の完全一致をバッチ内で検査する。再実行、既存データ、移行履歴のずれ、部分書き込みは失敗として扱い、結果不明時は読み戻しだけで確認する。別のDBや本番には適用しない。
