# SL-023 公式OAuth Providerによる専用MCP Staging

## 変更した範囲

Cloudflare Access Managed OAuthを既存Worker入口でそのまま使うと、正規OAuth接続のBearerがoriginへ転送されず、厳格なCookie拒否/Bearer確認と両立しなかった（[実測](sl-023-mcp.md)）。既存認証条件を削除せず、専用MCPにCloudflare公式 `@cloudflare/workers-oauth-provider` 1.5.0のOAuthAuthorizationServer/OAuthResourceServerを導入する。認可サーバーとresourceは同じ専用Workerに収め、別サービスを増やさない。既存Web/APIの認証は変更しない。

- `/authorize` は本人専用Cloudflare Accessで保護し、実行contextの専用AUDと固定issuer・subject・署名・期限で本人を検証。Adminの私設RPC `checkConsent` が同じ原本の署名と現行DB主体/読取（発行同意では発行）権限を独立検証する。公式Providerのブラウザ同意UIではクライアント名・callbackホスト・要求scopeを明示し、CSRF対策付きの一回だけの承認を行う。認可情報専用KVには公式ライブラリのgrant記録を保存する。Access JWTやWeb Cookieを保存しない。
- `/mcp` は正規OAuthの対象resourceであり、公式のresource serverがそのresource専用のBearerを要求する。Cookieのみ・サービス資格情報は認可されない。MCPのDB直結はない。resource URLは固定され、別origin/audience・外部CIMD・私用scheme・token exchangeは既定禁止。今回はローカルCodexの127.0.0.1 callbackだけにDCRを限定する。
- MCPの操作RPCは既存の閉じた命令を使う。OAuth ProviderモードのAdminは専用Worker内の `McpGrantValidator` 名前付きService Bindingに改めて照会し、resource、固定issuer・subject、期限、read/create scopeを確認する。さらに従来どおりDBの主体/権限・操作結果返却直前の失効を確認する。OAuth access tokenはこの同一アカウント内の限定RPC以外へ転送しない。HTTPの汎用操作・検証RPCルートはない。旧Access assertionとProvider tokenは混在できない。
- アクセストークン15分、refresh grant30分（固定期限）、DCR登録1日。公式Providerによるtoken失効とDB主体/権限撤回を使用する。Cloudflare Access側のログアウト/失効を、新たなProvider grantへ自動的に伝播させる保証はない。既発行grantの緊急停止は両WorkerのMCPフラグOFF、Provider revoke、DB主体/権限解除で行える。実Cloudflare KVの失効が地域間に反映される時間は未計測。Webのセッション期限は変えない。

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

## iOSへの将来展開（今回の承認対象外）

同じv1 `OAuthAuthorizationServer` は複数の正規resourceを別audienceで扱える。将来iOSに適用する際はAPIだけの別resource、scope、厳密なcallback登録、別の本人許可を定義し、既存MCP grantと相互利用できないようにする。現在はMCP一つだけを登録し、既存iOS/外部Admin APIの入口やクライアント認証を変更しない。公式の[resource serverパターン](https://github.com/cloudflare/workers-oauth-provider/blob/main/docs/resource-servers.md)を再利用し、別の自作認可エンジンは追加しない。
