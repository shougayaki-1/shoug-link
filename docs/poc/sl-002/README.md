# SL-002 / #29: OAuthのオフライン検査と単発Staging計画

[ADR-088（サービス中心のMCPホスト命名）](../../adr/ADR-088-mcp-domain-naming.md) の補足。これは契約の検査と手順書であり、デプロイや試験の自動起動は含まない。

## オフライン検査

Python 3標準ライブラリのみ。テスト専用の予約名 `.test` とJSONの正常系記録だけを検査する。HTTPを送らず、サーバーも起動しない。Pythonの監査フックはソケットと子プロセスの使用を拒否し、テスト自体もソケットを開かない。実トークン・秘密・ログ・署名鍵、アクセス権限変更、外部デプロイ設定は含まない。

`manifest.json` は観測項目だけを抜粋した合成記録で、`inputSchema` などを含む完全なMCPメッセージや、そのまま送信できるHTTPペイロードではない。

    python3 -IB docs/poc/sl-002/run_offline_rehearsal.py

期待する結果: `checks_passed: 26`、`network_calls: 0`。監査フックが拒否することは合成イベントで確認し、実際の接続は試みない。

確認：Dと同型のHTTPS `/mcp`、RFC 9728メタデータパス、通常の401とMetadata/Issuer/PKCE S256の記録、認可・トークン両方のResource一致、独立のAccess audienceを示すマーカー、ツール一覧と合成1件の読み取り。既存クライアント、Cloudflare、TLS、実PKCE／JWT検証、発行・更新・失効、環境の分離保証は検証しない。2026-07-28の正常系サンプルのみで、実クライアントのプロトコル版・互換モードは別途記録する。

## 実Stagingの計画（この検査では未実施）

対象を隔離Stagingの1回に固定する。以下は承認済み範囲と事前確認を照合するための手順であり、権限不足・費用・既存構成への影響があれば、別の操作で代替せず停止する。

| 項目 | 上限・スコープ |
| --- | --- |
| 候補URL | `https://mcp-dev.link.shoug.org/mcp` の1ホストのみ。代替隔離ゾーンなら同じ深さ・同じD命名を検証できるが、正規ホストの結果とは分ける。 |
| 試験資源 | Staging専用Worker 1、正規ホストのCustom Domain 1、Accessアプリ1、アプリ限定の許可ポリシー1。既存の検証用ID主体1名のみ。独立した `shoug-link-mcp-domain-rehearsal-dev` は仮名。 |
| 対象外 | 本番、管理画面、短縮URL、Gateway、既存Accessアプリ、WorkerやDB、共有DNS・CAA・ネームサーバー・課金設定。追加課金、有料製品、長期鍵、新規IdP、外部素材送付は禁止。D1、R2、Queues、Cron、Service Binding、自由入力ツール、新規ログ保存は不要。 |
| 回数 | 保護された読み取り専用ツール1回。プロトコルの通常初期化・一覧列挙・Discoveryは許すが、アプリを複数回作り直さない。実行枠は責任者が承認した1ウィンドウ（例：有効化後30分以内）、手動証跡取得は最大10回、意図しない通信・課金表示・上限警告は即停止。認証フローの内部リクエスト数、証明書発行の待ち時間は顧客側で固定できない。 |
| 費用 | 既存のWorkers FreeとZero Trust Free（席利用状況）、共有日次リクエスト・Worker・Custom Domainの残枠、追加明細なしを読み取りで照合。Domainの自動発行証明書のみ。請求や契約変更が必要・権限で確証が得られない場合は停止。アカウント全体に支出上限を設定しない。 |

1. **事前確認。一つでも不明なら変更しない。** 既存権限の範囲で、対象ホスト・Worker・Accessアプリの不在または専用利用許可、権威設定と親NS委任、DNS/Routesの競合、枠、検証ID、作成・撤去の権限を確認する。既存の1ホスト・1回の許可範囲と、期限・撤去を照合する。既存アカウントに対するプラン・権限の変更や、秘密そのものの取得・共有はしない。対象ホストと構成の照会がアクセス制限で確認できない場合、または追加請求を前提とする構成しか使えない場合、この無料案は実行しない。
2. **最小の隔離Workerから開始。** 承認後にのみ、無害な固定結果の読み取り（例：`mode: synthetic-rehearsal`）だけを用意。通常のAccessアサーションとWorker側認可の両方が成立するまで結果を返さない。本番のデータバインディングなし、`workers.dev` とPreviewをオフ。予定の単一ホスト・単一テスト主体のAccess/Managed OAuthを適用できる順序を確認してから、そのホストだけ接続。公開したまま認証を後付けしない。既存のレコードや他設定との差分があれば上書きせず停止。
3. **DNS/TLSと認証の通常経路を順に実測。** 権威DNSの対象ホストとSNI付きHTTPSを見て、新規証明書のチェーン・SAN・期限を記録。正規クライアント（Codex先行）の接続から、401が広告するRFC 9728先、返る `resource`、Issuer、登録方式、PKCE S256、通常の認可とトークン要求に入るResource、Staging専用audienceの一致を秘密を残さず確認。通常のツール列挙から固定結果を1回だけ取得。録るのは時刻、実クライアント版、公開パス、合否、所要時間、枠の確認の有無だけ。資格情報・Cookie/JWT・生リクエスト/レスポンスは保存しない。更新・失効の実試験と本番/他クライアントは、この1回と区別して未確認と記録し、別途許可された試験専用主体で行う。短期PoCで証明書の自動更新が発生しなければ、初回発行成功と更新の公式仕様だけを報告する。
4. **パス不一致は互換性未確認のまま停止。** MCP仕様では正規Resourceを `https://mcp-dev.link.shoug.org/mcp` と定義可能。標準well-known候補は `/.well-known/oauth-protected-resource/mcp` だが401の広告先を優先する。Cloudflareの一般Accessの文書例は独自メタデータURLでホスト単位のResourceを例示している。実MCPアプリでの挙動は現時点で未確認。RFC 9728 §3.3の整合性を満たさない場合、metadataの書換え、認可の緩和、自動フォールバックで通過扱いにしない。クライアントのログイン資格が実際に必要な場面では、本人がその画面を操作し、試験担当は入手しない。
5. **撤去。** 結果にかかわらず承認された枠で新規試験ホストの経路を外し、その試験用アプリとポリシー・Workerだけを撤去。ログアウト操作は全アプリに作用し得るので実ユーザーの共通セッションを無効化しない。Custom Domainを外しても証明書が残り得るため、当該時刻に試験作成した対象個別証明書（他のSANや対象なしと確認済み）だけを、撤去承認と権限がある場合に限り処理。不明なら触らず残存を報告。既存DNS・Worker・Access・料金設定を再照合し、試験ホストでサービスやログイン画面が残っていないことを確認する。

## 公式資料

- [MCP認可・Resource](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#resource-parameter-implementation) / [MCP Discovery](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery) / [RFC 9728 §3.3](https://www.rfc-editor.org/rfc/rfc9728.html#section-3.3)
- [Cloudflare Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/) / [一般Access Metadataの例](https://developers.cloudflare.com/cloudflare-one/access-controls/authenticate-agents/) / [Cloudflare席・料金](https://www.cloudflare.com/plans/zero-trust-services/)
- [Workers Custom Domainの証明書](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#certificates) / [証明書の更新](https://developers.cloudflare.com/ssl/reference/certificate-validity-periods/) / [Workers無料枠](https://developers.cloudflare.com/workers/platform/limits/) / [Accessセッション](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)
