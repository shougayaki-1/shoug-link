# ChatGPT の本人限定・読み取り専用接続（ステージング実績と本番候補）

## 設定

- MCP endpoint: stage=`https://mcp-dev.link.shoug.org/mcp`、prod=`https://mcp.link.shoug.org/mcp`
- OAuth issuer: endpointのoriginと完全一致。stage=`https://mcp-dev.link.shoug.org`、prod=`https://mcp.link.shoug.org`
- Dynamic client registration: `/oauth/register`（公開クライアント、token endpoint auth method: `none`）
- Authorization: `/authorize`（既存の専用Cloudflare Access本人確認）
- Token/revoke: `/oauth/token`, `/oauth/revoke`（既存公式Provider）
- Resource: endpoint と完全一致
- Scopes: `mcp:read mcp:analytics offline_access`。offline_accessは再接続軽減のため、既存の固定7日refresh grantだけを許可。
- Redirect URI: `https://chatgpt.com/connector_platform_oauth_redirect` **のみ**（ほかのChatGPT callback ID、別パス、ワイルドカード、複数URIは許可しない）。
- PKCE: S256。RFC 9207の `iss` は公開issuerと完全一致する。

現在の公式Cloudflare Workers OAuth Provider 1.5.0は、RFC 9207 issuer identificationを公表し、成功・拒否の登録callbackに一致するissuerを返す。よってOpenAI公式 [Authentication](https://developers.openai.com/plugins/build/auth) の固定callbackモードをDCRで利用できる。CIMDや外部client metadata取得は不要。ChatGPT管理ページの実callbackが固定値と一致しない場合は接続試験を停止する。異なるコールバックを勝手に許可しない。

各専用Provider Workerに `MCP_ANALYTICS_ENABLED=true` と `MCP_CHATGPT_ENABLED=true` を明示設定する。既存 `MCP_ENABLED=true` が必要。ChatGPT対応はこの2つの完全一致するhostnameだけに限定し、他のhostnameではフラグ誤設定でも有効にならない。Admin Workerは既存の分析DB・分析APIを再利用し、`MCP_ANALYTICS_ENABLED=true` のみ追加する。既存DB・Access・Codex/iOS認証設定の更新は不要。stageの既存別途開発候補を今回の本番へそのまま持ち込まない。

ChatGPTでは本人の個人限定・非公開カスタムMCP/plugin接続を作成し、OAuth/DCRを選択、上記scopeを指定する。既存Access本人としてログインし、明示同意してからチャットで分析を表示する。全公開、追加課金、管理用書込scopes、確認のための実本番データ作成・変更は行わない。

## 情報開示と境界

- フラグを明示有効にした専用stage/prodホストだけにおいて、**無資格の初期化・静的な読み取り専用tool一覧**を提供する。ツールごとの `_meta.securitySchemes` に必須OAuth scopesを明示し、分析resourceの参照URIだけを静的schemaに含める。匿名tools/call、resourceの一覧/実内容、リンクやアクセス集計実データは従来通り401。無効なBearerは公開schemaへフォールバックしない。
- 新しいChatGPT clientは登録済みの固定URIだけで、既存MCP read + analytics + 任意offline_accessの範囲に限定する。管理変更・発行・native scopesは追加しない。
- 既存のToken ResourceServer、Adminの独立した本人/期限/権限検証、CSRF、PKCE、DCRで登録済みのURIに送る処理は変更しない。公式Providerのrefresh scope交差（元grantから増えない）・期限・rotationも維持。
- MCP Apps対応ホストでは本人認可後に既存 `show_analytics_dashboard` の静的リソースを取得できる。表示データは既存3集約toolと同じ。未受入の直接メタデータ編集・pending action・承認UI試作はこのリリースに含めない。既存管理Webの編集処理を変更しない。

## 合成検証

`pnpm --filter @shoug-link/mcp-worker test:provider` が非対象ホスト、専用stage相当ホスト、専用prod相当ホストの3条件をローカル合成環境で試験する。stage/prod相当のhostnameはWorkerへのローカルdispatchにのみ使用し、実環境やChatGPTへ送信しない。

- 正式Provider metadataのexact issuer、S256、DCR method。
- 専用stage/prod以外はフラグが真でも固定callbackを登録できない。
- 固定callback DCR成功、別URI・複数URI拒否。
- RFC 9207を伴う成功/拒否、既存Access ownerの明示同意、異なるowner拒否。
- native/発行/metadata/提案scopeをChatGPT clientで要求すると拒否。
- anonymous initialize、read-only schema11、すべてのシステムデータとresource read拒否。
- 認証後のMCP Apps resource、合成アクセス集計、元の11 read-only scopes/tool維持。refreshに追加scopeを要求しても増えない。
- 既存Codexの7/9 tool surface、発行、既存管理Webとnative iOS経路の回帰。追加分析権限を持つCodexは13 tools、ChatGPT読み取り専用は11 tools。

stageの本人OAuth・読み取り11工具・通常ChatGPT WebのインラインGenUIは既に本人確認済み。本番の本人OAuth・通常ChatGPT Web表示は親担当の配備後受入として未確認。
