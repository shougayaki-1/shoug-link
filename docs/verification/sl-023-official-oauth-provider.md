# SL-023 公式OAuth Providerによる専用MCP Staging

## 変更した範囲

Cloudflare Access Managed OAuthを既存Worker入口でそのまま使うと、正規OAuth接続のBearerがoriginへ転送されず、厳格なCookie拒否/Bearer確認と両立しなかった（[実測](sl-023-mcp.md)）。既存認証条件を削除せず、専用MCPにCloudflare公式 `@cloudflare/workers-oauth-provider` 1.5.0のOAuthAuthorizationServer/OAuthResourceServerを導入する。認可サーバーとresourceは同じ専用Workerに収め、別サービスを増やさない。既存Web/APIの認証は変更しない。

- `/authorize` は本人専用Cloudflare Accessで保護し、実行contextの専用AUDと固定issuer・subject・署名・期限で本人を検証。Adminの私設RPC `checkConsent` が同じ原本の署名と現行DB主体/読取（発行同意では発行）権限を独立検証する。公式Providerのブラウザ同意UIではクライアント名・callbackホスト・要求scopeを明示し、CSRF対策付きの一回だけの承認を行う。認可情報専用KVには公式ライブラリのgrant記録を保存する。Access JWTやWeb Cookieを保存しない。
- `/mcp` は正規OAuthの対象resourceであり、公式のresource serverがそのresource専用のBearerを要求する。Cookieのみ・サービス資格情報は認可されない。MCPのDB直結はない。resource URLは固定され、別origin/audience・外部CIMD・私用scheme・token exchangeは既定禁止。MCPはローカルCodexの127.0.0.1 callback、iOSは専用private-use callbackだけを許可し、resourceに応じて登録・同意・交換を分離する。
- MCPの操作RPCは既存の閉じた命令を使う。OAuth ProviderモードのAdminは専用Worker内の `McpGrantValidator` 名前付きService Bindingに改めて照会し、resource、固定issuer・subject、期限、read/create scopeを確認する。さらに従来どおりDBの主体/権限・操作結果返却直前の失効を確認する。OAuth access tokenはこの同一アカウント内の限定RPC以外へ転送しない。HTTPの汎用操作・検証RPCルートはない。旧Access assertionとProvider tokenは混在できない。
- アクセストークン15分、明示的なoffline_accessがあるgrantのみ最大7日間のrefresh（固定期限・利用による延長なし、MCP/native共通）、DCR登録365日（公開client IDは資格情報ではない）。公式Providerによるtoken失効とDB主体/権限撤回を使用する。Cloudflare Access側のログアウト/失効を、新たなProvider grantへ自動的に伝播させる保証はない。既発行grantの緊急停止は両WorkerのMCPフラグOFF、Provider revoke、DB主体/権限解除で行える。実Cloudflare KVの失効が地域間に反映される時間は未計測。Webのセッション期限は変えない。

## 受入と配備の準備

合成 workerd: 本人限定Access同意、公式DCR/PKCEコード交換、resource限定read scope7ツール、refresh、新規発行明示scopeで9ツール、発行→同一キー再送1件→日本語検索→詳細→PNG復号→公開Worker302（転送先に追従しない）、DB権限撤回後の操作・新規同意拒否、公式token revoke後401に成功した。独立Admin境界の他resource/別主体/無効期限/読取のみの発行拒否/検証終了前の失効も試験する。Accessとデータは合成で、Cloudflare実認証/無料枠/TTL/実クライアントは別受入。

リポジトリの固定依存を導入後、ルートで `pnpm build`、`pnpm --filter @shoug-link/mcp-worker run bundle:oauth`。生成 `apps/mcp-worker/dist/oauth-worker.mjs` はProvider用。旧Worker用bundleは別に維持する。合成試験はローカル専用の信頼済みMiniflareを使い、[既存試験と同じESM bundle手順](sl-023-mcp.md)で Admin/Redirect/migrations をscratchに生成し、OAuth bundleを `mcp.js` にする。

```sh
node apps/mcp-worker/test/provider-rpc.mjs "$MINIFLARE_ENTRY" "$proof"
```

## Stagingのみの切替案（承認された構成作業）

公開入口を先に弱めない。公式の[Access application paths](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/)と[Cloudflare remote MCP auth](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/)に従い、次の順序で行う。設定値・本人識別子・トークンはリポジトリに記録しない。

1. 既存専用Staging Worker/AccessアプリとAdminの稼働version、本人限定Policy、環境別D1バインディング、無料枠を確認し、変更前の設定を安全な管理経路で保持。共有Web/API/分析のバインディング、Worker flags、secretを変更しない。無料の専用OAuth認可情報KVを1つだけ準備する。D1やR2をMCP Workerに接続しない。
2. MCP Workerに新OAuth bundleを先に配備し、既存の広いAccess保護はまだそのまま。既存本人識別値と `MCP_ADMIN -> Staging Admin:McpAdmin` を維持し、`OAUTH_KV` と `MCP_AUTH_MODE=oauth-provider` を追加。作成/ルールOFFのまま。旧Adminは新token形式とcheckConsentを受け付けないためfail-closed。逆にProvider未有効ではProvider入口は503。
3. 共有Staging Adminに新コードを統合する際、既存Web同梱entryとすべての既存バインディング/secret/varsを維持して、`MCP_AUTH_MODE=oauth-provider` と `MCP_GRANTS -> MCP Staging:McpGrantValidator` の限定Service Bindingだけ追加。旧MCP assertionはProviderモードで拒否。作成OFF。
4. 両者の配備と匿名拒否/独立境界を確認してから、既存専用MCPのAccessアプリだけを同じapp ID/audience/本人allowのまま `/authorize` に限定し、Managed OAuthをOFF。公式Providerは自身で `/mcp` とメタデータ・token/registerを保護する。実DB操作を行う `/mcp` は公式resource token必須。その他ルートは404。元のAccess policy、IdP、既存Web/API、本番、共用DNSは変えない。
5. 匿名 /mcp が401と正規メタデータ、/authorizeがAccess本人認証、CookieだけではMCP操作不可、別resource/主体が拒否になることを確認。その後は既存Mac上の隔離Codexで**新しいProviderの** OAuthログインを行い、本人が必要な同意だけ行う。旧Managed OAuth grantを新Providerへ持ち込まない。read scopeで合成対象の読取・QRを確認し、発行は別途両側フラグと明示同意・合成1件で確認する。
6. 異常時はまず作成停止・MCP停止。元のAccessアプリの全ホスト保護と設定を先に戻す。共有Adminを以前のversionへ戻して逆binding依存を外し、最後に専用MCP Worker旧versionへ切り戻す。元の設定とversionを再取得する。DB/既存リンクを巻き戻さない。OAuth KVを削除/再利用しない限り実dataには触れない。

## 同一基盤のiOS対応（追加承認範囲）

同じ公式認可サーバーを使用し、MCP /mcp とiOS /api/v1 を完全に別のresourceとして登録する。iOSの登録は org.shoug.link.staging:/oauth/callback 完全一致の公開client、scope は native:read, native:create, offline_access。MCPのloopback callbackと混在させない。既存 link-dev 側のWeb/API認証入口はそのまま維持する。Native用新resourceは同じ専用OAuth Worker上に追加する。Adminの新しい名前付き NativeAdmin は、session/一覧/詳細/通常発行の閉じたRPCだけを受け付け、既存のHono業務処理を再利用する。MCPとNativeは別々のトークン検証メソッドで独立照合する。追加の専用DBや別認可サービスは不要。

- MCP Worker: NATIVE_ADMIN -> Staging Admin:NativeAdmin のService Bindingを追加。既存MCP bindingと認可KV一つを共有する。NATIVE_ENABLED / NATIVE_CREATE_ENABLED はNativeの独立フラグ。
- Admin Worker: Web同梱entryにも NativeAdmin を名前付きexportし、既存 McpAdmin を維持。MCP_GRANTS bindingのvalidatorはresourceごとの異なるメソッドを持つ。Native grantだけでMCP側の操作はできず、逆も同じ。Adminの公開HTTP入口にnative RPCルートは追加しない。
- iOS API契約: GET /api/v1/session は200 {"ok":true}。GET /api/v1/links、GET /api/v1/links/{id}、POST /api/v1/links は既存のレスポンス契約と同一。発行は目的URL・slug・titleに限定し、別の冪等名前空間を使用する。
- ローカルworkerd統合: MCP/Nativeの相互resourceトークン拒否、nativeの固定callback同意、本人API session、read-only発行拒否、明示的な発行→再送1件→一覧・詳細照合→公開302、token失効を実測。実端末・Cloudflareでの最終確認は別途必要。

## 2027-01-01 専用Stagingの実受入記録（当日の配備内容）

- Accessの本人限定policy・app ID/audienceと既存Web/APIを保全し、専用ホストの `/authorize` だけをAccessで保護、MCP/nativeは公式Providerのresource tokenで保護する構成へ移行。匿名MCP・nativeは401、認可入口は302、別resourceの公開メタデータとPKCE S256を確認した。
- 公式Codex CLIで本人が読み取りscopeに同意し、Codex app-serverの正式MCP接続で7個の読み取りツールを確認した。iPhone実機から発行した合成リンク1件をMCPから検索・詳細取得し、PNGのQRを復号して短縮URLが一致した。実機→DB→MCPの同一対象の照合済み。
- iPhone実機のOAuth接続・合成短縮リンク発行は成功。ステージングに1件・revision 1・転送条件302が保存された。公開短縮URLのMac CLI GETは403だったが、通常Mac Chromeでは同じ合成リンクを正常に転送し、合成先の画面・最終URLを確認した。保護設定の変更は行っていない。CLIからの直接HTTP302は未確認。
- 同意画面のブラウザ互換性修正: 公式Providerが登録済みcallbackを厳密検証する前提で、CSP `form-action` に当該loopback originまたは許可済みnative schemeだけを追加し、既存のform先・frame拒否・その他のCSPを維持。HTMLのReferrer-Policyをstrict-originにすることで、Chromium/WebKitがフォームPOSTに正規Originを送り、exact Origin/CSRFの検証を保持する。URLのpath・queryは送らない。303と明示的HTML Content-Typeで同意完了後のcallbackを返す。合成実ブラウザと実Mac/iPhoneで確認した。
- MCPの発行フラグは共有Adminと専用Workerの双方でのみONにする。既存read-onlyのOAuth grantは昇格しない（切替後も正式クライアントから7ツールのみを確認）。発行scopeは別のclientで本人が明示同意した。新しい正式Codex MCP接続の9ツールを確認し、example.com宛の合成短縮リンクを1件発行、同一idempotency keyで再送して同一結果、検索・詳細・PNG QR復号まで照合した。ルール評価はOFFを維持。
- 本番、既存Web/APIの認証、実利用リンク、追加課金、外部DBコピーは変更していない。本人識別子、OAuthトークン、実クライアントの鍵・コードは証跡へ記載しない。


## 本番候補・再現可能なCI（2027-01-01）

本番側は従来の外部 `/api/v1` が無効。これをONにしたり新規の旧API用Accessアプリを作る必要はない。専用Provider Workerでのみ `MCP_AUTH_MODE=oauth-provider` かつ `ADMIN_API_ENABLED=false` を明示した場合、存在しない旧外部APIのaudienceを必須にしない。設定済みのaudienceは従来どおり検証し、Webと専用MCPの実audienceは必須・別値。共有Adminは従来のすべての設定を維持し、Web/旧API認証ロジックは変更しない。別resourceのnative私設RPCのみがiOS入口となる。

- 独立した本番候補の正規originは `https://mcp.link.shoug.org`。同じホストに認可サーバー・MCP `/mcp`・native `/api/v1` を置く。認可専用KVはstageとは別の無料領域1つ。既存本番Web/転送Worker/ドメイン/D1の構成変更や業務データコピーは不要。既存本番Webの再利用可能なowner限定Access policy（本人emailと既存login method要件、IdP）を新専用Accessにもそのまま適用する。DBの既存owner/read/create権限を公式管理経路で一致確認済み。新たな主体や権限付与は不要。
- iOSは既存署名・callback契約を維持し、stage/prodでissuer/resource・client登録・grant KV・端末側資格の名前空間を分離する。同意HTMLは本番/ステージングを区別し、正式なscope内容を表示する。
- 明示 `offline_access` を要求した場合のみ、公式Providerの認可コード交換時のgrant別TTLを7日固定とする。access tokenは15分、refresh rotation・resource分離・DB権限の再確認・失効を維持し、延長用idle TTLは使わない。scopeなしならrefresh tokenを発行しない。Accessログアウトのみで永続grantが必ず失効するとは扱わず、Provider revoke・既存DB権限停止・対象フラグ停止を使う。本番とstageのgrantは混在させない。
- 合成検証をCI必須化：固定版Miniflare 4.20260205.0と公式Provider 1.5.0、既存実Web埋込entry・MCP/native私設RPC・合成D1/KV・合成Access署名・リダイレクトWorker。`pnpm check` 後 `pnpm --filter @shoug-link/mcp-worker test:provider`。ローカルでworkspaceチェック434/434と新CI同等のProvider E2Eが合格。MCP/native両方で7日固定期限、refresh rotation後も期限不変、offline_accessなしではrefreshなし、合成期限切れ拒否、grant失効、独立audience、旧外部API無効のままWeb/Native/MCPが利用できることを確認した。

### 承認済み配備の手順と復旧（本番準備案、まだ未実施）

1. 統合候補のCI/独立確認を合格させ、既存Admin/Redirect配備version、Web埋込assets、全binding/runtime、Access、DB分離を固定照合する。旧Adminの `ADMIN_API_ENABLED=false` を維持する。対象外Workerや既存Web/転送の設定を操作しない。
2. 専用の本番Access appは初期は新ホスト全体を既存本番の本人限定再利用policyで保護する。認可専用の新KVを1つ準備する。Workerは登録前にMCP/nativeの全機能OFF・Admin service bindingなしのfail-closed版で準備し、名前付き `McpGrantValidator` をexport。workers.dev/preview OFF、データ・ログの外部送信なし。既存Access/DBの資格・値をローカルへ取り出さず、公式管理API内だけで正規の非秘密識別metadataを設定する。
3. 共有Adminの旧versionと既存すべてのbindings/secret/runtimeを保持したまま、承認済み同一Web資産を同梱した候補を配備。専用Providerの正規aud/issuer、`MCP_GRANTS`、MCP/nativeの独立フラグのみ追加調整。旧外部APIは無効。専用Workerはまだfail-closedで稼働する。
4. 専用本番Workerに共有AdminのMcpAdmin/NativeAdminの限定service bindings、公式Provider resourceを追加し、新専用ホストを正式に関連付ける。初期Accessを維持しつつ正規設定の一致を確認する。最後に新専用Access appだけ `/authorize` に絞る（owner policy/IdP/aud保全、Managed OAuth OFF）。匿名MCP/nativeの401、認可入口のAccess認証、正規metadata、旧Web/APIの非回帰を確認する。
5. 本人の正式同意後、MCP tool一覧と既知の不存在合成slugの検索、native `/api/v1/session` のみで本番接続を確認。実リンクの一覧内容・本番の新規発行・本番データの変更は受入に利用しない。発行の機能受入は前記合成と専用stageの実発行結果を用いる。
6. 異常時は新専用Access appをまず全ホスト保護に戻して対象フラグ停止、共有Adminを元のversionへ戻し、専用Workerはfail-closed版へ。既存Web/転送/D1を復元で巻き込まない。grant KV/業務データを削除しない。
