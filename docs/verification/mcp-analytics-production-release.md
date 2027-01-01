# Shoug Link 読み取り分析 MCP / ChatGPT リリース

対象基点: GitHub main `7b5c16c66b68e68c4b714960717e79cdc6265d0e`。ステージングで受け入れた公式MCP Apps分析・ChatGPT OAuth接続のうち、読み取りだけを本番候補へ移植する。既存mainの通常管理Web、発行、iOSは保持する。管理メタデータの直接編集、pending action、承認カード試作とDB migrationは未採用。Core DBのschemaや管理Webには変更なし。

## 配置前条件（2027-01-01 読取時点）

| 対象Worker | 現100% version | 現binding数 | 今回の追加 |
|---|---|---:|---|
| shoug-link-admin-prod | `8292bd86-e345-4bfe-9066-9ce7dcb218a0` | 25 | `MCP_ANALYTICS_ENABLED=true` |
| shoug-link-mcp-prod | `8617d80d-b0a4-42fc-8b3c-f8a0a4e76a7e` | 16 | `MCP_ANALYTICS_ENABLED=true`、`MCP_CHATGPT_ENABLED=true` |

既存Adminには分析専用 `ANALYTICS_DB` binding・`ANALYTICS_API_ENABLED=true`・独立 `MCP_GRANTS` RPC binding がすでに存在。既存Providerには `MCP_ADMIN` と iOS用のbinding・設定が存在する。新DB・追加権限割当・DB変更・Access/DNS/WAF/課金設定変更なし。別DBのコピーなし。両Workerの実runtimeは compatibility_date = 2026-02-05、usage_model = standard であり、配置前に再照合し維持する。既存secret値は読み出さない。

## 配置・復旧

1. 最新mainとCI合格SHA、lockfile、正確なbuild成果物を確認。既存Webの標準build/埋込を維持。
2. 既存の2 Workerのactive/latest versionとbinding/設定を再取得し、上記と差があれば親判断まで停止。
3. 公式Versions APIでまずAdminの新versionをupload。既存25 bindings継承＋分析flag1だけ、runtime完全一致を検証後100%配備。新しいscopeやpublic discoveryは旧Providerからまだ利用できない。旧version保持。
4. Providerの新versionをupload。既存16 bindings継承＋分析flag、ChatGPT flag2だけ、runtime完全一致を検証後100%配備。旧version保持。個別のデータ取得や発行をせず、公式匿名metadata・schema11、未認証data/resource拒否、既存Web/login・Native metadata/session拒否などの非業務確認。
5. 本人が通常ChatGPT Webから新しい本番専用の本人限定OAuth/DCR接続を作成。固定callback・scopeを確認し、実際の分析グラフ表示を確認。stageの接続・資格情報を本番へ転用しない。実データ作成試験は不要。
6. 問題時は先にProviderを旧versionへ100%戻し、新規scope/公開discoveryを停止。続いてAdminを旧versionへ100%戻す。両旧version保持、DB rollback不要。既存Web・既存Codex9 tools・iOS通常接続を保全する。新分析credentialが再接続を要求する可能性はあるため説明する。

## 境界と確認

- 通常の既存発行は同じ `mcp:create`、読み取りは同じ `mcp:read`。追加分析は独立 `mcp:analytics`＋既存DB権限 `analytics:read`、個別・上位の追加入場に `links:read` が必要。
- ChatGPT固定callbackでの新しいgrantには read/analytics/offline_access のみを許可。発行・管理変更・iOS scopeは許可しない。使用するendpoint/issuerは `https://mcp.link.shoug.org/mcp` / `https://mcp.link.shoug.org`。stageの固定hostも同じコードで明示flagの時だけ許可。ほかのhostは拒否。
- 既存Web/Native書込、原本/監査、DB migrations、転送workerのソース変更なし。
- 実ChatGPT表示はstageで確認済み。本番の実接続は親担当の明示配備・本人認証後にのみ確認する。
