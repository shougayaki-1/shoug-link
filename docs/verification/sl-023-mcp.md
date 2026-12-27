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
- ローカル workerd の独立2 Worker と一時 D1 で名前付き RPC を実行。ネットワークはループバックに限定し、合成エッジが Host と Access コンテキストを提供。各 Worker の JWKS 要求をローカルで合成公開鍵に応答させ、それ以外は拒否。誤った audience を拒否し、作成・再送・読み取り・QR・権限撤回の5件を記録。リンク・履歴・outbox は各1件。テスト専用のエッジは配備物に含めない。
- 再現には pnpm build 後、信頼済みローカルの esbuild 0.28.2 で apps/mcp-worker/dist/index.js と apps/admin-worker/dist/worker.js を個別に ESM へバンドルする。フラグは `--bundle --minify --format=esm --platform=browser --conditions=workerd,worker,browser --target=es2022 --external:cloudflare:workers`。隔離した一時ディレクトリの直下に mcp.js、admin.js、packages/core-db/migrations のコピーを migrations/ として配置。apps/mcp-worker/test/local-rpc.mjs を test/ に置き、外部通信・ホームへのアクセスを遮断して `node test/local-rpc.mjs <既設Miniflareの絶対パス>` を実行。配備やクラウド接続は不要。
- Codex CLI 0.172.0 で mcp add の --url と mcp login のヘルプを確認。実アカウントへの登録、Managed OAuth の discovery・同意・更新、エッジでのヘッダー転送、実サービスでの実行、無料枠 CPU 計測は未実施。#2 と #29 の承認済み検証が先。テスト結果から本番提供可とは判断しない。

## Web 同梱版との共存

`node apps/admin-worker/scripts/embed-web.mjs` の生成物にも同じ名前付き `McpAdmin` を含める。バインディング設定と利用許可は別途必要で、HTTP から RPC を直接呼び出す経路は設けない。前記の手順で `apps/admin-worker/dist/direct-entry.js` も一時ディレクトリの `direct.js` にバンドルし、`node test/local-rpc.mjs <既設Miniflareの絶対パス> --with-web` を追加実行する。

ローカルでは Web の署名済み本人で HTML を取得でき、API または MCP 用の署名では 401、Web の `/mcp` では 404 になった。読取権限を撤回すると Web は 403、RPC も失敗した。実 Access の入場判定はこの試験に含まない。Web・API・MCP の audience は個別に必要で、設定値の重複を HTTP の各入口でも拒否する。
- 復旧時は作成、シミュレーション、MCP の順に停止できる。即時停止は両 Worker の MCP_ENABLED を解除。既存の履歴・予約・監査を保持し、DB の巻き戻しは行わない。

[Cloudflare Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)、
[Service Binding RPC](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/)、
[Cloudflare MCP handler](https://developers.cloudflare.com/agents/model-context-protocol/apis/handler-api/)、
[MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
