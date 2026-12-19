# ADR-088: サービス中心のMCPホスト命名と分離

- 状態: Dを第一候補として検証する提案。採用、実行構成への反映、本番有効化は未承認。
- 関連: [#29: 階層型MCPドメイン](https://github.com/shougayaki-1/shoug-link/issues/29)、[#2: Cloudflare・認証PoC](https://github.com/shougayaki-1/shoug-link/issues/2)、[#23: MCP実装](https://github.com/shougayaki-1/shoug-link/issues/23)
- 更新対象: ADR-004・ADR-058・ADR-070のホスト命名のみ。認証、Worker分離、Adminの権限境界は維持。

## 選択肢

| 案 | 本番候補 | Staging候補 | 運用・移管の違い |
| --- | --- | --- | --- |
| D: サービス中心型（第一候補） | `https://mcp.link.shoug.org/mcp` | `https://mcp-dev.link.shoug.org/mcp` | Link配下で役割を一覧できる。各MCPホストは独立運用可能。将来 `link.shoug.org` を委任する場合は、その管理ホスト自身と配下の環境・APIも同じDNS移管範囲になり、個別移管とは分けて扱う。 |
| A: 機能中心型（比較） | `https://link.mcp.shoug.org/mcp` | `https://link-dev.mcp.shoug.org/mcp` | 全サービスのMCPを同じ名前空間に並べられる。Link一式を管理用ホストと一括委任できず、逆に `mcp.shoug.org` 全体の委任は他サービスとGateway候補にも及ぶ。必要なら対象ホストだけ個別移管する。 |
| B: フラット型（代替） | `https://link-mcp.shoug.org/mcp` | `https://link-dev-mcp.shoug.org/mcp` | A/Dと同じホスト単位の分離。第一階層なのでフルセットアップのUniversal SSL対象。多階層固有の運用条件を満たさない場合に検討する。 |
| C: 共通ホスト型（将来のみ） | `https://mcp.shoug.org/link/mcp` | 未定 | Accessのパス別ポリシーは使えるが、同一オリジンと入口障害を共有。サービス個別のDiscoveryと認可に加え、Gateway配備と監視が必要。DNSによるパス単位の移管はできない。 |

Dを採用した場合の標準は、サービス入口 `{service}.shoug.org`、MCP本番 `mcp.{service}.shoug.org`、MCP Staging `mcp-dev.{service}.shoug.org`、MCPパス `/mcp`。必要なときだけ `api.{service}.shoug.org` 等を追加する。既存の短縮・管理ホストと他サービスは変更しない。`mcp.shoug.org` は将来のGateway用に確保し、今回の専用ホストにしない。Gateway実装は対象外。

既存の `MASTER_SPEC.md`、`02-architecture.md`、`06-integrations.md` の旧専用 `mcp.shoug.org`／`mcp-dev.shoug.org` は未採用の旧設計値で、実行構成に転記しない。今回のD/A/B/Cも有効な接続先ではない。採用の証跡が揃ってから関連設計書・Issue・環境設定に反映し、MCPを停止したままのv0.1をこの判断だけでは止めない。

## DNS・移管の比較（公式仕様）

- **非委任が前提。** D/Aとも、有効な親 `shoug.org` ゾーンに完全一致の[Workers Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#add-a-custom-domain)を登録する。Dのために `link.shoug.org` のWebホストを付け替えたり、子ゾーンを作成したりする必要はない。親ラベルと配下ホストは異なる名前。既存CNAMEの禁止は登録先と同じホスト名に対する制約であり、別名の子ホストの禁止ではない。ただし祖先がNS委任済みなら、親ゾーンではその名前と配下の[レコードが影になる](https://developers.cloudflare.com/dns/manage-dns-records/reference/shadowed-records/)ため、親ゾーンに追加しない。
- **Cloudflare内の子ゾーン化。** [Subdomain setup](https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/)で子ゾーンを別管理するのはEnterpriseのみ。仮にDで `link.shoug.org` を[子ゾーンに移す](https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/setup/parent-on-full/)場合、新ゾーンのapexが管理ホスト自身になる。そこから下の本番・StagingのMCPや将来のAPIも移管範囲で、DNS以外のWorkers・ルール・証明書・Accessの移管や再関連付けも別に検証する。既存の `link-dev.shoug.org` と短縮ホストはDの子ゾーン外。この移管は今回行わない。
- **外部DNSへの委任。** Cloudflareのフルセットアップを親にした[外部NSへの委任](https://developers.cloudflare.com/dns/manage-dns-records/how-to/subdomains-outside-cloudflare/)はFreeでも可能。ただし親のCloudflare CDN/セキュリティは委任先に引き継がれず、親ゾーンのWorkers Custom DomainやAccessを同じ構成のまま使えるとは扱わない。外部を権威DNSとしながらCloudflareのプロキシをホスト単位で使う[Partial setup](https://developers.cloudflare.com/dns/zone-setups/partial-setup/)はBusiness/Enterpriseで、今回の無料案に含めない。
- Dは**名前の整理と将来のDNS移管単位**の選択で、無料の独立管理権限を保証しない。通常の担当交代や同一アカウント内のWorker移管は、DNS委任と分離し、誰がWorker・DNS/Routes・Accessを変更できるかを[既存権限](https://developers.cloudflare.com/workers/authorization/)で確認する。別アカウントへの移管を、サブドメインの命名だけで完了したと扱わない。

## TLS・認証・運用（公式仕様と設計上の判断）

- **証明書。** フルセットアップの[Universal SSL](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/)はゾーンapexと第一階層。A/Dの第二階層は、[Workers Custom Domainが生成するCloudflare管理証明書](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#certificates)で覆い、別途Advanced Certificate Manager契約は不要。[管理証明書の更新](https://developers.cloudflare.com/ssl/reference/certificate-validity-periods/)は自動だが、[CAA/DCV](https://developers.cloudflare.com/ssl/edge-certificates/changing-dcv-method/troubleshooting/)などの条件で発行・更新に失敗し得る。対象アカウントの費用・初回発行・更新は別々に記録する。
- **認証。** 委任や名前の階層ではなく、MCP、管理、本番、Stagingで別Worker・別Accessアプリ・別audienceを使う。[Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)ではクライアント向けトークンとWorkerが検証するAccess JWTは別であり、同一Accessアプリの複数ホストにはトークンが共用される。[Accessのワイルドカード](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/)は階層をまたがないため、必要なホストを完全一致で指定する。A/B/Dは別オリジンでも同じサイト扱いになり得るので、[アプリCookie](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/)を親ドメインで共用せず、必要なOrigin/CORSのみ許す。MCPはAdminの限定[Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/#configuration)のみ利用し、D1/R2に直接接続しない。Service Bindingの呼び先Workerは同一Cloudflareアカウントが必要で、呼び元のAccess認証コンテキストは引き継がれない。Admin側の認可を省略せず、Workerの片側だけを別アカウントへ移して同じ接続が維持できるとは扱わない。
- **無料枠と再利用。** [Workers Free](https://developers.cloudflare.com/workers/platform/limits/)はアカウントあたり10万リクエスト/日を共有し、Custom Domainsの上限は100/ゾーン。[Zero Trust Free](https://www.cloudflare.com/plans/zero-trust-services/)は最大50ユーザー。非委任のD/A/Bはいずれも本番・StagingのMCP用に2ホスト登録を想定し、不要なGateway/APIホストは作らない。実利用量、Managed OAuthのアカウントでの利用可否、Cの追加処理は未実測。構成の再利用は環境・ホスト・Worker・Accessアプリの対応表を入力にし、[Worker Domain](https://developers.cloudflare.com/api/workers/domains/methods/update/)と[Accessアプリ](https://developers.cloudflare.com/api/zero-trust/access/applications/methods/update/)のリソースを分ける。[Terraform運用](https://developers.cloudflare.com/terraform/best-practices/)に沿い、同じリソースを複数手段で変更しない。CIは差分確認と許可された配備を分離し、既存ホスト・委任・担当権限に差分があれば止める。
- **復旧とGateway。** [Workerバージョンのロールバック](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)とは別に、ホスト割り当て・DNS/委任・証明書・Accessの復旧を定義する。Custom Domainの削除だけでは証明書は消えない。D/A/Bは環境別入口を切り戻せる一方、同一アカウントの枠と親ゾーンは共有。Gatewayを将来追加しても既存のMCPホストを無断で移さず、Gatewayへ切り替えるクライアントは正規リソースURLと再認可を別途検証する。

## 実測した範囲（2026-12-19 14:28–14:29 JST）

権威DNS `pedro.ns.cloudflare.com` に非再帰・読み取りのみで照会し、権威応答（AA）を確認した。`shoug.org` のNSは2回答。`link.shoug.org` と `mcp.shoug.org` のNS、A/Dの本番・Staging計4ホストのA/AAAA、Bの本番・Staging計2ホストのAは、いずれも `NXDOMAIN`、回答0件だった。これは当時のその公開権威サーバーの応答のみを示す。ダッシュボード上の設定・予約、非公開ゾーン、TLSの発行/更新、Access/OAuth、費用の状態は証明しない。DNS、認証、配備は変更していない。

別途、オフラインのPython URL/CookieJar検査を合成ホストで実施した。Dに相当する `mcp.link.home.test` / `mcp-dev.link.home.test` には、管理側Cookieの `Domain=link.home.test` を指定すると両ホストへ送られ、Domainを省略したホスト限定Cookieでは送られなかった。Gateway候補と同一オリジンになるのはCだけだった。これは合成URLとCookieスコープの確認で、ブラウザ・Access・Cloudflareの実動作は未検証。

## 採用ゲート

1. **隔離Stagingで無料運用とTLSを確認。** 既存ルート・委任・公開範囲、対象アカウントの無料枠／証明書契約を事前に確認。許可済みの隔離StagingでDNSとTLSチェーン・SAN・期限を観測し、初回発行と自動更新の実観測を混同しない。更新未観測は期限監視とともに未確認のまま残す。
2. **#2で正規クライアントのOAuthを確認。** 401から [MCPのProtected Resource Metadata・RFC 8707 resource・PKCE](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)を経た合成読み取り、個別audience、更新・失効を確認する。クライアント登録方式とCodexでの試験、[ChatGPT要件](https://developers.openai.com/plugins/build/auth)と実クライアント動作を分けて記録する。許可したStagingのみ公開し、`workers.dev`／[Preview](https://developers.cloudflare.com/workers/previews/custom-domains/)は使わないか閉鎖する。
3. **分離と移管を確認。** 同一アカウントの担当交代と別ゾーンへのNS委任を分離した可逆手順を示し、Workerとホスト／Accessを切り戻せることを確認する。Dで無料・自動更新・認証分離が満たせない理由がサービス階層に固有ならAも比較する。多階層に共通する問題ならBを候補に戻す。Managed OAuthそのものの非互換は、ホストを替えただけで解決扱いにせずMCPを停止のままとする。Cは将来の別ADR。
4. **決定を反映。** #29に結論と実測／未検証を書き、採用後に関連仕様・Issue・環境設定を揃える。追加費用、本番DNS・認証変更、初回本番配備、既存サービス移管は別途承認とし、この文書だけで実行しない。
