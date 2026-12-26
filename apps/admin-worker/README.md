# 管理API Workers側（#6、Draft）

- `POST /api/v1/links`: 認可を通った `destinationUrl` を短縮リンクとして保存します。省略時は確認済み既定ドメイン、指定時は確認済みドメインのみ選択します。`Idempotency-Key` が必須で、同じ主体・操作・正規化済み入力は24時間以内に元の応答を返します。予約・履歴・監査・Outbox・冪等記録はCoreの同じバッチです。宛先は冪等記録に複製しません。
- `GET /api/v1/links`: 現在も `links:read` がある本人だけが新規作成日時降順（同時刻はUUIDv7降順）で最大50件、`limit` 1–200、`cursor`で続き、`q`（タイトル・slug・宛先の文字列部分一致）、`status`、`domainId`、`favorite=true|false`の任意絞り込みを利用します。通常は削除済みを除外し、`status=deleted` だけでゴミ箱を選びます。カーソルは選択条件のダイジェスト付きで、条件を変更すると再検索が必要。件数・検索対象の推測、無権限を空の成功として返す処理はありません。一覧項目にタイトル、説明、`isFavorite`、個別ETagを含めます。フォルダ・タグでも絞り込みできます。任意ソート・ヘルスは後続仕様です。
- `PATCH /api/v1/links/:id`: `links:update` と設定を返すための `links:read` が独立して必要。`destinationUrl`、`title`、`description`（明示nullでクリア）、`isFavorite`（真偽値）、`folderId`、`tagIds`、`startsAt`、`expiresAt`、`status`（active/pausedのみ、削除済みは復元の別経路）に限定。強い対象IDと版のETagによる `If-Match` 未指定428、不正・古い版412、競合409、同一 `Idempotency-Key` と正規化された変更は24時間以内に元の版の結果を返します。新しいURL予約・付け替え・削除・復元は行いません。PATCH結果には分類と期間、タイトル、説明、お気に入りも含みます。冪等記録にURL・設定値を複製せず、正規の不変版履歴から現在の権限で読み戻します。権限を失った場合は結果を推定・開示しません。
- `DELETE /api/v1/links/:id` と `POST /api/v1/links/:id/restore`: 論理削除と復元の独立した正規入口です。`links:delete`/`links:restore` を操作ごとに分け、設定を戻り値で開示する `links:read` も必須。本文・queryは受けず、強いIf-MatchとIdempotency-Keyで同じ対象/版の意図を確定します。削除は主URLを不活性にして永久予約・ID・全履歴を残し、復元は元のactive/pausedの状態と同じ主URLだけを復帰させます。既存正本の削除状態、予約の整合、元版、現在も確認済みactiveドメイン、現在も自己ループしない宛先を検証します（不適合なドメインや宛先も削除は可能）。一回の原子batchの成功時だけ履歴・監査・Outbox・冪等応答を追加し、過去版結果は現在の権限で読み戻します。物理削除・別URLの予約・再利用・通常PATCHによる復元はできません。
- `GET /api/v1/links/:id`: 別個の閲覧権限を持つ所有者だけが、保存された1件を読み戻せます。作成・取得は `Cache-Control: no-store` と改訂版の強いETagを返します。HonoルートとOpenAPI 3.1の作成入力は同じZod定義です。エラーは先行するadmin-contractの型と互換です。
- 入口は外部用のBearer経路だけです。Cloudflare Accessで受け付ける不透明トークンと、Workerが独立検証するアプリJWTを区別します。Workerの `ctx.access.aud` も固定のAdmin audienceに一致しなければ拒否します。署名鍵は固定の設定済みAccessチームからのみ取得し、設定済みAdminオリジン・発行元・単一のAdmin audience・有効期限を検証します。署名済みの `sub` は設定済みの単一所有者 (`ACCESS_OWNER_SUBJECT`) に固定し、Coreの有効な `owner` と操作別権限も照合します。認証情報をクエリや本文では受け取りません。署名済み整数秒期限を現在DB認可・作成/編集の同一batch終端・HTTP最終応答まで保持し、失効時の成功情報/ETag/Location露出を防ぎます。Cookieを使う内部API、Service Token、MCPからの呼出しは未接続です。
- 未設定・既定OFFです。この変更はCloudflareルート、環境値、シークレット、アカウント、DB割当、初期権限を作成しません。権限migrationにも初期値はありません。#2でAdmin本人の発行元・audience・subject・失効、プレビュー迂回防止、OIDCのみの許可方針、資格情報を分離したデプロイを実証し、別途承認を得るまでは有効化しません。2026年11月時点の[公式仕様](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#ctxaccess-limitations)上、Static AssetsのRouter経由とService Bindingでは `ctx.access` が引き継がれません。#2でAdmin APIがAccessを経て直接Workerを起動できる構成を確認するまでは停止し、ヘッダーによる代替は採用しません。Workerが試験なしでOAuthトークンの失効を検出できるとはみなしません。

## 検証

`pnpm check` で、Hono実リクエスト → 合成鍵による署名検証 → メモリーSQLiteのCoreトランザクション → 読戻しを検証します。合成鍵・ドメイン・架空データのみ。JOSEのローカルキー取得はテスト用関数としてテストから注入しており、HTTP入力では選べません。通常Workerは設定済みAccessチームのJWKS以外を使いません。

外部用 [TypeScript SDK](../../packages/admin-sdk/README.md) は上記6操作に対応します。

残作業: Cookie＋CSRF内部ルートとUIの接続、全一覧フィルタと詳細構成の拡張。リクエスト制限・実D1・隔離Access経路はリリース前に別途確認します。これは#6の完了ではありません。

一次資料: [Access JWTの検証](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)、[D1のbatch](https://developers.cloudflare.com/d1/worker-api/d1-database/)、[Honoルートのテスト](https://hono.dev/docs/guides/testing)。

### 変更履歴の参照（#10）

外部APIの `GET /api/v1/links/:id/versions` は論理削除後も `links:read` で参照可能です。版番号の降順に変更種別、記録日時、復元元の版を返します。既定50件、limit 1〜200、次ページは同一リンクで nextCursor を cursor に渡します。個別の `GET /api/v1/links/:id/versions/:version` だけが snapshot を含み、V1の宛先、タイトル、説明、状態、ドメインID、slug、お気に入り、期間、記録済みの分類を返します。未知のスキーマ版は503。現在版の更新用ETagは履歴から取得できません。差分UI・過去版への復元・複製は別途実装します。

### Web専用の作成経路（実環境OFF）

上記の内部ルート未接続という記述のうち、クイック作成のみローカル実装。Webビルドの VITE_WEB_API_ENABLED と Worker の WEB_API_ENABLED は既定OFF。Web専用の WEB_ACCESS_AUDIENCE は外部 ACCESS_AUDIENCE と異なる必要があります。WEB_CSRF_SECRET は独立した32バイト乱数の小文字16進表現を想定。配備・権限・秘密設定は未実施。

GET /internal/api/csrf と POST /internal/api/links は同一オリジンのブラウザーから X-Shoug-Web: 1 を要求します。前者で認証セッションに束縛した最長5分の署名付きトークンを発行。後者は Origin と X-CSRF-Token も検証し、既存の作成権限・冪等処理を共有します。セッション更新時は再取得が必要。Cookieと署名済みアサーションが一致しない場合は拒否します。#2 で [Access Cookie](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/) の転送・一致と [Workers の Access コンテキスト](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) が同時に成立することを確認するまで有効化しません。成立しない場合は構成の再検討が必要です。

Web内部経路は作成に加えて、一覧・単件・版一覧・版詳細の GET と、編集・論理削除・復元を追加。認証後に外部APIと同じ認可・版条件・冪等処理を使用します。Web側は全更新に CSRF と Origin を要求し、クエリは一覧・版一覧のみ許可します。API有効化の条件と既定OFFは変更しません。

### フォルダ・タグの作成（#9）

外部 `/api/v1` と内部 `/internal/api` に共通の POST を追加。内部では同一オリジンの Access セッションと CSRF トークンが必要。どちらも `links:read` と下表の個別権限を現在の所有者に要求する。既存のリンク作成権限からは分類作成を許可しない。権限の初期値や付与処理は含めない。

| POST | 追加権限 | 入力 |
| --- | --- | --- |
| `/folders` | `folders:create` | `name`、任意の `parentId`（UUIDv7。省略・null はルート） |
| `/tags` | `tags:create` | `name`、任意の `color`（#RRGGBB。省略・null は未設定） |

名前は制御文字を除く128文字以内とし、前後の空白を除き NFC で表示用に保存。重複判定は NFKC、前後空白除去、小文字化の順で、フォルダは親単位、タグは全体で行う。作成成功時は一覧と同じ形式の単一項目を201で返す。存在しない親や入力エラーは422、名前の重複と冪等キーの内容違いは409。

`Idempotency-Key` は必須。同じ主体・操作・正規化した入力なら24時間は同じ結果を返す。分類、監査、Outbox、冪等記録を同じバッチに含め、冪等応答には生成 ID のみ保存する。合成署名と SQLite で同時作成、期限切れキー、権限失効、途中失敗のロールバック、Web の CSRF を確認。実 D1 と Access 環境は未検証。


### リンクへの分類の割当（#9）

外部 `/api/v1` と内部 `/internal/api` で共通。既存の分類IDを指定します。リンクの作成時に分類を指定する場合は `links:create` と `links:read` が必要です。編集には `links:update` と `links:read`、強い `If-Match` と `Idempotency-Key` が必要です。Webの書き込みはすべてCSRF検証を通します。

- `POST /links` と `PATCH /links/:id` で `folderId` と `tagIds` を任意に指定できます。編集時に省いた項目は保持、`null` でフォルダ解除、`[]` でタグ全解除です。
- `PUT /links/:id/tags` は `{"tagIds":[]}` の形でタグだけを入れ替えます。割当は既存のUUIDv7を重複なしで最大50件。絞り込みは従来どおり最大10件です。タグの指定順は冪等性に影響しません。
- リンク一覧・単件は分類IDを返します。履歴復元は版に記録された分類だけを戻し、分類を記録していなかった版では現在の分類を保持します。[検証記録](../../docs/verification/sl009-link-assignment.md)

### 分類の管理（#9）

`GET /folders/:id` と `GET /tags/:id` は `links:read` が必要。個別表現と強い ETag を返す。
同じパスの PATCH は `folders:update` または `tags:update`、DELETE は `folders:delete` または `tags:delete` を読み取り権限に加えて要求する。権限を自動付与しない。どちらも個別取得時の If-Match と Idempotency-Key が必須。

PATCH は名前と、フォルダの parentId またはタグの color の一部を指定できる。parentId の null は最上位、color の null は色なし。無変更、循環、親の不存在は422。DELETE は本文なしで、子フォルダやリンク（ゴミ箱も含む）がある分類を409で拒否する。成功は200で対象の id のみを返す。続けて操作する前に再取得する。Web の同等操作は /internal/api 配下で既存のオリジン・セッション・CSRF 検証を適用する。
