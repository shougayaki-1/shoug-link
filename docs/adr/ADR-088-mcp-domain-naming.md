# ADR-088: MCPのホスト命名とサービス分離

- 状態: 提案（M0で検証。構成への反映・本番有効化は未承認）
- 関連: [#29: 階層型MCPドメイン検証](https://github.com/shougayaki-1/shoug-link/issues/29)、[#2: Cloudflare・認証のPoC](https://github.com/shougayaki-1/shoug-link/issues/2)、[#23: MCP実装](https://github.com/shougayaki-1/shoug-link/issues/23)
- 更新対象: ADR-004・ADR-058・ADR-070のホスト命名のみ。認証、Worker分離、Adminの権限境界は維持。

## 背景と提案

`mcp.shoug.org` をShoug Linkが専有すると、今後の別サービスや共通窓口で名前を再利用できない。サービス単位でMCP Workerの配備・停止を分け、共通窓口は後から検討できるようにする。

| 比較 | 本番候補 | Staging候補 | 運用上の違い |
| --- | --- | --- | --- |
| A: 階層型（第一候補） | `https://link.mcp.shoug.org/mcp` | `https://link-dev.mcp.shoug.org/mcp` | 環境ごとに完全一致のCustom DomainとAccessアプリ。サービス追加時に同じ手順を反復でき、障害と復旧はホスト単位。 |
| B: フラット型（代替） | `https://link-mcp.shoug.org/mcp` | `https://link-dev-mcp.shoug.org/mcp` | Aと同じ独立性。第一階層なので通常のUniversal SSLの対象。A固有の証明書・運用上の問題がある場合に検討する。 |
| C: 共通ホスト（将来の比較のみ） | `https://mcp.shoug.org/link/mcp` | 未定 | Accessのパス別ポリシーは使えるが、同一オリジン・ルート・入口障害を共有する。サービス固有のDiscovery・認可とGateway自身の運用が追加で必要。 |

Aを採用した場合の命名は、本番 `{service}.mcp.shoug.org`、Staging `{service}-dev.mcp.shoug.org`、MCPパス `/mcp`。短縮URL・管理画面のホストは対象外。`mcp.shoug.org` を単体サービスに割り当てず、将来の共通窓口候補として空ける。

既存の `MASTER_SPEC.md`、`02-architecture.md`、`06-integrations.md` にあるShoug Link専用の旧 `mcp.shoug.org`／`mcp-dev.shoug.org` は、今回の検証で選択し直す旧設計値であり、実行構成に転記しない。採用後に関連仕様を一括更新するまでは、このADRも有効な接続先ではない。MCPの有効化は保留し、MCPを含まないv0.1をこの判断だけでは止めない。

## 公式資料で確認したこと（2026-12-19）

- フルセットアップの[Universal SSL](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/)の範囲はゾーンのルートと第一階層。これと別に、[Workers Custom Domainsの証明書](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#certificates)は多階層ホストにも完全一致のCloudflare管理証明書を生成し、別途Advanced Certificate Managerを要しない。[自動更新](https://developers.cloudflare.com/ssl/reference/certificate-validity-periods/)は管理証明書の機能。A/Bは、当該ゾーンがすでに利用可能で枠内なら、ホストの階層だけを理由に追加の証明書契約を必要としない。実アカウントの料金・証明書更新結果は未確認。
- [Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#add-a-custom-domain)は有効なゾーンとWorkerが必要で、既存CNAMEに上書きできない。完全一致のホストを元のゾーンで個別管理する想定で、子ゾーン委任は前提にしない。[Workers Free](https://developers.cloudflare.com/workers/platform/limits/)はアカウント共有10万リクエスト/日、Custom Domainsはゾーンごとに100。[Zero Trust Free](https://www.cloudflare.com/plans/zero-trust-services/)は50ユーザーまで。既存サービスを含む残り枠とManaged OAuthの実際の利用可否を確認するまで、総額0円は確定しない。CでもGatewayの追加処理と運用は必要だが、料金・負荷は未測定。
- [Access Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)はクライアントに不透明なOAuthトークンを発行し、Worker側にはAccess JWTを渡す。同一Accessアプリの複数ドメインではOAuthトークンを共有できるため、MCP、管理、本番、StagingはAccessアプリとaudienceを分ける。[Accessのホスト/パスの一致](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/)では第一階層ワイルドカードでより深いホストを保護できない。
- A/Bは別オリジンでも同じサイト扱いになり得るため、Cookieを親ドメインと共有せず、必要なOrigin/CORSだけを許可する。[AccessのCookie](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/)および[CORS](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/cors/)の挙動は隔離環境でも確認する。MCPの外部OAuthとAdminのブラウザ認証は独立。MCPからAdminの限定Service Bindingだけを利用し、D1/R2に直接接続しない。
- [Workersのロールバック](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)はコードのバージョンを戻すもので、DNS・証明書・Accessの設定や接続リソースを同時に戻すものではない。構成は別に復旧手順を持つ。Custom Domainを削除しても証明書は自動削除されない。

## 採用ゲート

1. **DNS/TLS・費用。** 許可された隔離Stagingで、観測した既存レコード・ルートと競合しないこと、HTTPSのチェーン・SAN・期限、課金なしで収まる枠を記録する。更新の仕様と実際の更新観測を別に記録し、未観測なら期限監視と切替判断を残す。
2. **実クライアント認証。** #2に合流し、正規クライアントで401から [MCPのProtected Resource Metadata・RFC 8707 resource・PKCE](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)を経て合成データの読み取りを行う。正規URLとAccessアプリの個別audienceの対応、更新・失効、クライアント登録方式（CIMD/DCR/事前登録のうち実際に使えるもの）を記録する。Codexを先行し、[ChatGPTの要件](https://developers.openai.com/plugins/build/auth)と実クライアントでの可否を別に扱う。Managed OAuthの互換性が未確認なら、ホストをBに替えるだけで解消したとは扱わず、認可を緩めない。
3. **分離と可逆性。** 許可済みStaging構成で、本番・他サービスに作用しない別Worker・Access・Service Bindingと、外部に公開しない `workers.dev` / [Preview](https://developers.cloudflare.com/workers/previews/custom-domains/) を確認する。完全一致ホストのWrangler/API/IaCの差分をレビューし、競合時に止める。A/B/Cごとに1サービス追加で必要な操作と、Worker／DNS／TLS／Accessの切り戻しを比較する。正規エンドポイントが変更された場合は、クライアントの接続先変更と再認可を計画する。
4. **記録と判断。** 公式確認・隔離試験結果・本番未確認を区別して記録する。A固有の課題で安全かつ無料の解決が証明できなければBを選定候補に戻す。Cは共通窓口の別ADRとする。実環境の変更、追加費用、既存サービスへの影響、初回本番公開は別途承認とし、この文書で有効化しない。

**現時点の結果:** 公式資料と既存仕様を照合したのみ。隔離環境・本番でのDNS解決、証明書発行・更新、OAuth、ルーティング、料金および性能は未測定。構成変更・デプロイは行っていない。
