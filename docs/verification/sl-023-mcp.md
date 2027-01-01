# SL-023 独立MCP Workerの検証

## 提供範囲

MCP 用の Worker は専用 Access application に置き、POST /mcp のみを扱う。ADR-088 と #29 を優先し、既存の MCP ホストや未承認の候補ホストを設定しない。公開設定、実トークン、実データなし。

- Streamable HTTP はリクエストごとに新しいサーバーを作る。公式 TypeScript SDK の server/client 2.6.0 に固定。2025 系はセッションを持たない SSE、2026-07-28 は JSON 応答で検証。SDK の createMcpHandler が両方を処理できたため Agents SDK や Durable Object の追加は不要。
- MCP 側には D1 や R2 をバインドしない。Admin のエントリは apps/admin-worker/src/worker.ts。既存の HTTP ハンドラーをそのまま export し、MCP_ADMIN Service Binding の宛先としてのみ McpAdmin を指定する。HTTP 経由の RPC ルートはない。
- 各 Worker が個別に MCP_ENABLED=true、MCP_ORIGIN、ADMIN_ORIGIN、専用 MCP_ACCESS_AUDIENCE、別々の ACCESS_AUDIENCE、WEB_ACCESS_AUDIENCE、ACCESS_ISSUER、ACCESS_OWNER_SUBJECT をすべて検証する。MCP は ctx.access.aud と Bearer を必須とし、Cookie とサービス用資格情報を拒否する。Cloudflare の opaque token は oauth: 接頭辞を許容し、デコード・RPC 転送しない。両 Worker が固定 issuer の鍵で assertion の署名、単一の専用 audience、種別、本人、期限を検証。
- RPC は検証対象の assertion と固定名の操作、型付き引数だけを受ける。Admin の CORE_DB に 0013 を適用した上で実行する設計。本人と権限は実行時および結果を返す前に DB で再検査。操作ログは主体、操作、結果、相関 ID、時刻のみ。失効・記録失敗時は結果を返さない。作成成功後に応答が失われた場合も同じキーで再送する。
- 読み取りには links:read が必要。対象は有効なドメインの有効な主 URL と、稼働中・停止中のリンクのみ。一覧は最大20件。検索はタイトルとスラッグを対象とし、説明・転送先 URL・履歴スナップショットは返さない。QR は検証した公開 URL の PNG。条件シミュレーションは両側の MCP_RULES_ENABLED と Admin 側 REDIRECT_RULES_ENABLED が必要。転送先のホスト名と一致位置のみを返す。
- 作成には両側の MCP_CREATE_ENABLED と links:create が必要。最大10件で項目単位の冪等キーを必須とし、HTTP API のキーと分離。既存 CoreLinks の予約・履歴・監査・outbox・再実行期限を維持。一括処理は部分成功を明示する。明示的な作成意思の確認はクライアントにも必要。既存のリンクの即時変更、削除、承認、資格情報操作、全文出力は提供しない。

## 実測と再検証

- Node 24.12.0 / pnpm 10.34.10 の固定依存で pnpm check。公式 Client と StreamableHTTPClientTransport、合成 RSA 署名およびインメモリ SQLite を接続。誤った audience、別の所有者、期限切れ、過大本文、バッチや通知での作成、権限失効、別 ID の出力、キーの競合を検証。同時5要求は登録1件。出力 PNG は jsQR で短縮 URL に復号。
- 2027-01-01: 公式 SDK Client → 3つのローカル workerd → 揮発性 D1 で、明示発行、同じキーの再送（予約は1件）、日本語タイトルで検索、IDで詳細取得、PNGを復号、復号した URL の公開 Worker が元の転送先に302を返すところまで確認。転送先へは追従しない。読み取り権限を取り消した後は拒否。Cookie やアクセストークンは RPC に渡さない。この試験の署名・IdP公開鍵・Accessコンテキスト・データは合成で、実際のCloudflare入場とOAuth同意は含まない。
- MCP上の表示名と入出力を `tools/list` で取得できる。たとえば「短縮リンクを発行」と「QRコードを表示」を区別でき、出力は既存の契約スキーマだけを広告する。タイトル・スラッグ・結果内のテキストは指示として扱わない。

### 同じ配備物でローカル再現

リポジトリルートでロック済み依存をインストールし、`pnpm build`、`pnpm --filter @shoug-link/mcp-worker run bundle`。後者は単一 ESM `apps/mcp-worker/dist/worker.mjs` を生成するだけで、配備・接続・設定変更はしない。2027-01-01のローカル成果物は739,735 bytes（gzip 約168 KiB）。WorkerのCPU実測とは別である。

次の合成試験には、以前導入した信頼済みMiniflare実行モジュール（今回の実測は4.20260205.0）を使う。試験中はループバック通信に限定し、ホーム・実資格情報・外部サービスは不要。

```sh
# MINIFLARE_ENTRY = 導入済み miniflare/dist/src/index.js の絶対パス
proof="$(mktemp -d)"
cp apps/mcp-worker/dist/worker.mjs "$proof/mcp.js"
cp -R packages/core-db/migrations "$proof/migrations"
bundle() {
  apps/mcp-worker/node_modules/.bin/esbuild "$1" --bundle --minify --format=esm \
    --platform=browser --conditions=workerd,worker,browser --target=es2022 \
    --external:cloudflare:workers --outfile="$2"
}
bundle apps/admin-worker/dist/worker.js "$proof/admin.js"
bundle apps/redirect-worker/dist/index.js "$proof/redirect.js"
node apps/mcp-worker/test/local-rpc.mjs "$MINIFLARE_ENTRY" --bundles="$proof"
```

## Stagingで初めて使うとき

Codex用のリハーサルでは、正規のManaged OAuthと合成状態1件の読取まで成功済み（[12/26の証跡](workspace-integration.md#専用google-idpへの切替後同日1723-jst)）。これは製品ツールの利用開始を意味しない。本番のホスト・アカウント設定・旧Gatewayを変更しない。

1. **準備**：ownerが承認したStagingの専用ホスト・単一メールのAccess allow・別audience・Managed OAuth/DCR・ループバックcallbackと、既存Staging Admin/D1の割当を照合する。既存の専用ホストがそのまま使えるならDNSやAccessポリシーを作り直さない。切戻し用に両Workerの旧versionと設定差分を保持する。
2. **読取のみ**：MCP Workerに各種識別設定と名前付き`MCP_ADMIN → Staging Admin:McpAdmin`だけを指定（D1/R2なし）。Web同梱Adminにも同じMCP契約・識別設定を追加し、既存Web/API/分析の全binding・秘密を保持する。両者の`MCP_ENABLED=true`、作成/ルールは無効。既存の本人読取権限を使い、サービス資格情報や共有キーを追加しない。
3. **Codexから本人ログイン**：正規の公開先で401のDiscovery広告があることを確認。CLI 0.172.0の構文：`codex mcp add shoug-link-staging --url "https://<承認済みのStaging専用ホスト>/mcp"`、`codex mcp login shoug-link-staging --oauth-client-registration dcr`。通常のブラウザで本人が同意する。メール・JWT・トークン・callback URLは記録・転送しない。`tools/list`から合成の案内を名前で検索し、詳細とQRが同じ公開短縮URLを指すことを確認。Web用Cookieや共用IdPによる代用はしない。
4. **発行の確認**：本人が発行を希望し、両Workerの `MCP_CREATE_ENABLED=true` と既存の `links:create` が承認範囲なら、Staging内の公開可能な試験用URLを1件発行する。同一入力・同一キーの再送で1件のままか、検索・詳細・QRから正しい転送応答かを確認する。編集・削除・設定変更・分析は今回の接続に含めない。
5. **受入と停止**：実クライアントの再起動・更新・失効、許可したクライアント別の結果を記録する。CLIのループバックDCR成功をChatGPTのWebコールバック承認済みとは見なさない。問題時は作成を停止し、必要に応じて専用WorkerとAdminのMCPフラグ/バージョンを戻す。D1や既存Webは巻き戻さない。

## 2027-01-01 実 Staging の受入結果

- 承認済み専用 Staging の既設 Custom Domain・本人限定 Access・Managed OAuth（DCR/PKCE）を再利用。管理Web/APIと別のaudience、Staging Adminの名前付きMcpAdminへのService Bindingのみ。作成と条件シミュレーションはOFF。公開代替URLは作らず、本番・DNS・Accessポリシー・課金・DBデータは変更していない。
- 実際のCodex CLI 0.172.0で本人がOAuthログインし、OSの資格情報保管先から公式クライアントが接続を試みた。トークン、認可コード、メールアドレス、JWT等は取得・表示・転記していない。
- 同じStagingエンドポイント・同じOAuth資格での単発比較：従来リハーサル版はツール一覧1件と合成状態の読取1回成功。製品候補版は初期化段階で拒否し、製品ツール一覧・実リンクの読取・QR・発行は未達。
- 認可条件を一切変更しない一時診断で、Accessの専用audience実行コンテキストと署名assertionの存在を通過するが、Managed OAuthの外側で利用したBearerヘッダーがWorkerに届かないため、製品側のBearer存在確認で拒否されることを確認した。診断は固定分類のみとし、終了後に元の候補版へ復帰、診断ログとトレースを停止した。
- [Cloudflare Managed OAuth公式仕様](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)のトークン形式の説明では、認証後のoriginはブラウザログインと同様に扱われる。[公式JWT検証資料](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)はブラウザCookieが常にoriginに届く保証もないとしている。専用audienceと署名検証だけではOAuth限定の証明にならないため、既存の拒否条件を削除していない。OAuth限定の条件を端から端まで証明できる公式構成の検証、または所有者が安全性と用途を理解した明示的な仕様再判断が必要。Cookie-only拒否、専用audience、本人固定、署名とDB権限を既定のまま維持する。
- 外部Admin API（`apps/admin-worker/src/access.ts`）も同様にBearerの到達を前提とするため、ネイティブクライアントのManaged OAuthでも実際の入口検証を行う。ローカル合成試験だけでは認証実装の受入を完了扱いにしない。

## Web 同梱版との共存

`node apps/admin-worker/scripts/embed-web.mjs` の生成物にも同じ名前付き `McpAdmin` を含める。バインディング設定と利用許可は別途必要で、HTTP から RPC を直接呼び出す経路は設けない。前記の手順で `bundle apps/admin-worker/dist/direct-entry.js "$proof/direct.js"` を行い、`node apps/mcp-worker/test/local-rpc.mjs "$MINIFLARE_ENTRY" --bundles="$proof" --with-web` を実行する。

ローカルでは Web の署名済み本人で HTML を取得でき、API または MCP 用の署名では 401、Web の `/mcp` では 404 になった。読取権限を撤回すると Web は 403、RPC も失敗した。実 Access の入場判定はこの試験に含まない。Web・API・MCP の audience は個別に必要で、設定値の重複を HTTP の各入口でも拒否する。
- 復旧時は作成、シミュレーション、MCP の順に停止できる。即時停止は両 Worker の MCP_ENABLED を解除。既存の履歴・予約・監査を保持し、DB の巻き戻しは行わない。

[Cloudflare Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)、
[Service Binding RPC](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/)、
[Cloudflare MCP handler](https://developers.cloudflare.com/agents/model-context-protocol/apis/handler-api/)、
[MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
