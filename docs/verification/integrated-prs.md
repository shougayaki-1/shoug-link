# 統合候補の照合と引き継ぎ

2026-12-27 JST。対象は main `66ab51f`、その 5 コミット先の develop `a94e039`、統合 PR 作成前の Open PR 31 本と Open Issue 28 件。**コードの統合可否と公開の可否は別に判断する。** 既存 Staging・本番への配備、実データへの操作、Issue の完了処理は行っていない。

## 採用した履歴

既存の [#43 の検証記録](workspace-integration.md)を基点に、先行する #35〜#42 と取り込み済みの機能を再利用した。元 PR の先端 29 本は Git の祖先として到達できる。#74 は #56 との分岐点 `2a50e0c` より先の 3 コミット（`36f514a`、`64016da`、`371c832`）だけを `a28e00a` で移植した。**実験用 #56 はマージしない。** #56 での緑のチェックや試験用設定を本候補の合格根拠に含めない。

PR 番号から元の変更ファイルを参照できる。比較元は各 PR の base、件数は分岐点から記載の先端までのファイル数で、重複を含む。レビュー欄は GitHub の提出済みレビュー件数。元 PR の先端に Workspace check がない場合は「—」、Devin Review だけの場合は「Review のみ」とした。通常 CI を個別に再実行していない。

| PR と対象 | 比較元 | 先端 | ファイル | レビュー | 元の CI | 取り込み |
| --- | --- | --- | ---: | ---: | --- | --- |
| [#35](https://github.com/shougayaki-1/shoug-link/pull/35/files) Core 予約・履歴 | develop | `e7c0443fc` | 10 | 2 | [成功](https://github.com/shougayaki-1/shoug-link/actions/runs/50593935508/job/156113695958) | #43 経由 |
| [#36](https://github.com/shougayaki-1/shoug-link/pull/36/files) Admin 作成・取得 | #35 | `7cc9e02d5` | 18 | 4 | — | #43 経由 |
| [#37](https://github.com/shougayaki-1/shoug-link/pull/37/files) Redirect 解決 | #35 | `502690b45` | 6 | 1 | — | #43 経由 |
| [#38](https://github.com/shougayaki-1/shoug-link/pull/38/files) Web クイック作成 | develop | `cb0d74dfd` | 14 | 1 | [成功](https://github.com/shougayaki-1/shoug-link/actions/runs/51741592728/job/159953528098) | #43 経由 |
| [#39](https://github.com/shougayaki-1/shoug-link/pull/39/files) 最終判定・案内 | #37 | `480252850` | 3 | 0 | — | #43 経由 |
| [#40](https://github.com/shougayaki-1/shoug-link/pull/40/files) PWA・外観 | #38 | `0202e42b0` | 10 | 1 | Review のみ | #43 経由 |
| [#41](https://github.com/shougayaki-1/shoug-link/pull/41/files) 履歴参照 | #36 | `9209d5884` | 5 | 0 | — | #43 経由 |
| [#42](https://github.com/shougayaki-1/shoug-link/pull/42/files) 共通 SDK | #36 | `7b75f6f1e` | 14 | 1 | Review のみ | #43 経由 |
| [#43](https://github.com/shougayaki-1/shoug-link/pull/43/files) 基盤と先行機能の結合 | develop | `c2452e680` | 109 | 0 | [成功](https://github.com/shougayaki-1/shoug-link/actions/runs/51936100779/job/160575873337) | 履歴あり |
| [#54](https://github.com/shougayaki-1/shoug-link/pull/54/files) 転送イベント | #43 | `14042ca35` | 4 | 0 | — | 履歴あり |
| [#55](https://github.com/shougayaki-1/shoug-link/pull/55/files) QR 装飾・読取 | #43 | `4e32cda71` | 9 | 0 | — | 履歴あり |
| [#56](https://github.com/shougayaki-1/shoug-link/pull/56/files) 実験用の結合試験 | develop | `beb52a6c0` | 277 | 0 | [成功](https://github.com/shougayaki-1/shoug-link/actions/runs/51933574512/job/160567890753) | **除外** |
| [#57](https://github.com/shougayaki-1/shoug-link/pull/57/files) 分類・版復元 | #43 | `b2c0ad021` | 14 | 0 | — | 履歴あり |
| [#58](https://github.com/shougayaki-1/shoug-link/pull/58/files) 解析 DB・再集計 | #54 | `f0122e108` | 9 | 0 | — | 履歴あり |
| [#59](https://github.com/shougayaki-1/shoug-link/pull/59/files) CLI・認証 | #43 | `3884410a9` | 15 | 0 | — | 履歴あり |
| [#60](https://github.com/shougayaki-1/shoug-link/pull/60/files) 分類 UI・一括編集 | #57 | `03b031d8d` | 13 | 0 | — | 履歴あり |
| [#61](https://github.com/shougayaki-1/shoug-link/pull/61/files) 別名・共通 ID | #57 | `c9bc5131f` | 14 | 0 | — | 履歴あり |
| [#62](https://github.com/shougayaki-1/shoug-link/pull/62/files) 分析 API・画面 | #58 | `5338a78b1` | 20 | 0 | — | 履歴あり |
| [#63](https://github.com/shougayaki-1/shoug-link/pull/63/files) フォルダ・タグ管理 | #60 | `30e73e8ba` | 16 | 0 | — | 履歴あり |
| [#64](https://github.com/shougayaki-1/shoug-link/pull/64/files) 別名 UI | #61 | `ebdd167a4` | 8 | 0 | — | 履歴あり |
| [#65](https://github.com/shougayaki-1/shoug-link/pull/65/files) MV3・Raycast | #59 | `17613f8ff` | 44 | 0 | — | 履歴あり |
| [#66](https://github.com/shougayaki-1/shoug-link/pull/66/files) メタデータ Jobs | #43 | `539522975` | 13 | 0 | — | 履歴あり |
| [#67](https://github.com/shougayaki-1/shoug-link/pull/67/files) 上限・確認画面 | #61 | `5eb5c2dc1` | 9 | 0 | — | 履歴あり |
| [#68](https://github.com/shougayaki-1/shoug-link/pull/68/files) 上限管理・回数保持 | #67 | `5049c43c8` | 22 | 0 | — | 履歴あり |
| [#69](https://github.com/shougayaki-1/shoug-link/pull/69/files) 条件別転送 | #61 | `a236005bf` | 33 | 0 | — | 履歴あり |
| [#70](https://github.com/shougayaki-1/shoug-link/pull/70/files) 状態監視 | #66 | `33639e98f` | 23 | 0 | — | 履歴あり |
| [#71](https://github.com/shougayaki-1/shoug-link/pull/71/files) Apple 共通・iOS | #43 | `def592cdc` | 31 | 0 | — | 履歴あり |
| [#72](https://github.com/shougayaki-1/shoug-link/pull/72/files) macOS | #71 | `bb9cf64df` | 19 | 0 | — | 履歴あり |
| [#73](https://github.com/shougayaki-1/shoug-link/pull/73/files) パスワード保護 | #68 | `034fa4198` | 34 | 0 | — | 履歴あり |
| [#74](https://github.com/shougayaki-1/shoug-link/pull/74/files) Webhook | #56 | `371c83266` | 27 | 0 | — | 固有差分 |
| [#75](https://github.com/shougayaki-1/shoug-link/pull/75/files) 専用 MCP・Admin RPC | #69 | `b859b60a4` | 29 | 0 | — | 履歴あり |

元 PR の提出済みレビュー 10 件はいずれも COMMENTED。#42 の未解決スレッドにある SDK の同時更新待ちについては、#43 に取り込まれた「実際に使用したトークンを再更新できる」回帰試験と処理を維持した。元のスレッドは変更していない。承認数への加算はしない。

## 競合と統合判断

#54〜#75 のうち #56 を除く 21 本について、各分岐点からの変更パスを照合した。延べ 406 件、重複を除いて 276 ファイル、うち 47 ファイルが複数 PR の変更対象だった。#43 の先端と統合後を比較して消えたパスは `BulkPause.tsx` だけで、#60 の `BulkActions.tsx` が一括停止を引き継いだ。署名付き画面の一括停止試験も残している。

<details>
<summary>重複した 47 ファイルと変更元の PR</summary>

| パス | 本数 | 元 PR |
| --- | ---: | --- |
| `apps/admin-worker/src/index.ts` | 11 | #57、#61、#62、#63、#65、#68、#69、#70、#73、#74、#75 |
| `pnpm-lock.yaml` | 10 | #55、#58、#59、#62、#65、#66、#69、#73、#74、#75 |
| `apps/admin-worker/src/contracts.ts` | 9 | #57、#61、#62、#63、#68、#69、#70、#73、#74 |
| `apps/admin-worker/test/api.test.mjs` | 9 | #57、#61、#62、#63、#68、#69、#70、#73、#74 |
| `packages/admin-sdk/src/index.ts` | 9 | #57、#59、#61、#63、#65、#68、#69、#73、#75 |
| `packages/core-db/src/index.ts` | 8 | #57、#61、#63、#68、#69、#70、#73、#75 |
| `packages/admin-contract/src/links.ts` | 7 | #57、#61、#63、#68、#69、#73、#75 |
| `apps/admin-web/src/features/links/quick-create/internal.ts` | 7 | #63、#64、#68、#69、#70、#73、#74 |
| `apps/admin-web/src/features/links/list/LinkList.tsx` | 6 | #55、#60、#64、#68、#69、#73 |
| `packages/core-db/test/local-d1.mjs` | 6 | #57、#61、#63、#68、#69、#73 |
| `packages/admin-contract/package.json` | 6 | #62、#65、#69、#70、#74、#75 |
| `apps/admin-web/src/features/links/history/LinkHistory.tsx` | 5 | #57、#60、#68、#69、#73 |
| `apps/redirect-worker/src/index.ts` | 4 | #54、#67、#69、#73 |
| `packages/admin-sdk/README.md` | 4 | #57、#61、#63、#69 |
| `apps/admin-web/src/features/links/LinkEditor.tsx` | 4 | #60、#68、#69、#73 |
| `apps/admin-web/test/worker.browser.mjs` | 4 | #60、#63、#64、#69 |
| `packages/core-db/test/contracts.test.mjs` | 3 | #57、#68、#69 |
| `apps/admin-web/src/AdminApp.tsx` | 3 | #62、#70、#74 |
| `apps/admin-worker/package.json` | 3 | #62、#74、#75 |
| `apps/jobs-worker/src/index.ts` | 3 | #66、#70、#74 |
| `apps/jobs-worker/test/local-worker.mjs` | 3 | #66、#70、#74 |
| `packages/core-db/package.json` | 3 | #69、#73、#75 |
| `apps/admin-worker/README.md` | 2 | #57、#63 |
| `packages/core-db/README.md` | 2 | #57、#61 |
| `packages/analytics-db/src/index.ts` | 2 | #58、#62 |
| `packages/analytics-db/test/rollup.test.mjs` | 2 | #58、#62 |
| `apps/cli/package.json` | 2 | #59、#65 |
| `apps/cli/src/oauth.ts` | 2 | #59、#65 |
| `apps/cli/test/oauth.test.mjs` | 2 | #59、#65 |
| `apps/admin-web/src/features/links/list/ClassificationFilters.tsx` | 2 | #60、#63 |
| `apps/admin-worker/test/oauth.test.mjs` | 2 | #65、#75 |
| `packages/admin-contract/src/oauth.ts` | 2 | #65、#75 |
| `apps/jobs-worker/package.json` | 2 | #66、#74 |
| `apps/jobs-worker/src/metadata.ts` | 2 | #66、#70 |
| `apps/jobs-worker/src/storage.ts` | 2 | #66、#70 |
| `apps/admin-web/test/confirmation.browser.mjs` | 2 | #67、#73 |
| `apps/redirect-worker/src/confirmation.ts` | 2 | #67、#73 |
| `apps/redirect-worker/src/usage-limit.ts` | 2 | #67、#73 |
| `apps/redirect-worker/test/local-usage.mjs` | 2 | #67、#73 |
| `apps/admin-web/src/features/links/quick-create/QuickCreate.tsx` | 2 | #68、#73 |
| `apps/admin-web/src/features/links/quick-create/model.ts` | 2 | #68、#73 |
| `apps/admin-web/test/usage.browser.mjs` | 2 | #68、#73 |
| `apps/redirect-worker/package.json` | 2 | #69、#73 |
| `clients/apple-core/Sources/ShougLinkCore/Keychain.swift` | 2 | #71、#72 |
| `clients/apple-core/Sources/ShougLinkCore/OAuth.swift` | 2 | #71、#72 |
| `clients/apple-core/Tests/ShougLinkCoreTests/WorkflowTests.swift` | 2 | #71、#72 |
| `clients/ios/App/ShougLinkApp.swift` | 2 | #71、#72 |

</details>

- Core と共有契約から Admin、公開転送、Web、各クライアントへ順に整合させた。古い分岐で上書きしないよう #43・#59・#65 の最新差分も再照合した。
- 主 URL と別名は同一の上限を使う。HEAD、確認画面、転送許可前の拒否では消費しない。許可確定後は通信が途切れても回数を戻さない。成功イベントだけをルール別集計に渡す。ルールと回数制限・パスワードが競合する保存や復元は両方向とも 409。既存の不整合は 503 とし、転送先を開示しない。最後の保護解除後に現行版のメタデータ処理を再開できる。
- Web と API の audience 重複や不正設定を DB アクセス前に拒否する。Bearer のパディングは末尾に限定。署名検証後に配信する追加画面の遷移先と JS は機能ごとに限定し、QR の遅延読込と Web 配信時の名前付き Admin RPC を両立させた。MCP の DB 直接アクセス、HTTP での RPC 公開、固定キー、承認の自己申告を許可しない。
- 既存の合成データによる検索試験を再利用し、説明・タグの検索、並べ替えとカーソルを統合した。未提出の分析表示・CSV 拡張、バックアップ作業、追加の認証診断案は含めない。既存作業の差分を破棄していない。
- 依存監査で見つかった [Hono](https://github.com/advisories/GHSA-fchq-xxfc-3c5m) と [domutils](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) 等の指摘に対し、Hono を 4.13.28 に更新し、WXT が使う LinkeDOM 0.18.15 の htmlparser2 のみ 11.0.0 に限定した。型検査・拡張のビルドと動作試験を実施。監査レベルや CI ワークフローは緩和していない。

## Issue ごとの受入状況

「確認」は特記がなければ合成データを使ったローカル試験の範囲。実環境の記録は過去のものだけを引用した。未検証の前提を後続機能の合格とみなさない。全 Issue を開いたまま引き継ぐ。

| Issue | 実装・確認した範囲 | 残る条件 |
| --- | --- | --- |
| #2 | [過去の本人照合](sl-008-staging-core.md)、合成 JWT、別 audience・重複設定・失効拒否 | **保留**。下記の厳格な OAuth 要件、環境別権限と迂回防止 |
| #3 | [隔離したローカル D1](../poc/sl-003/local-d1.md)、競合、0 件更新の副作用、1 万件、旧 PoC の export 往復 | **保留**。実 D1 の同時実行、共有枠と復旧後の整合 |
| #4 | UUID v7、6 文字と任意 slug、予約・削除後の再取得拒否、版・監査・outbox | 明示 SQL を使用。Drizzle 要件の差異、実 D1 移行 |
| #5 | [GET・HEAD](sl-005-redirect-worker.md)、Host、no-store、302・404・410・503、循環・不正 URL 拒否 | エッジ経由での反映と障害時の挙動 |
| #6 | [署名付き Admin](sl-006-list-edit-offline.md)、権限、CRUD、復元、If-Match・冪等性、共通 SDK | 実 Access・外部 API、全操作の契約整合と実環境の制限 |
| #7 | [クイック作成](sl-007-quick-create.md)、編集、停止、復元、外観、manifest、機密キャッシュ防止、狭幅と広幅の操作 | iPhone 実機と支援技術による確認 |
| #8 | [テスト専用 CI とビルド記録](sl-008-build-evidence.md)、初期登録の失敗条件 | **保留**。信頼ルート、Staging、監視、復元、互換ロールバック、初回公開承認 |
| #9 | [階層・タグ・お気に入り・1 万件検索](sl009-classification.md)、重複と循環の拒否、一括操作、並べ替え | 実 D1 の遅延・予算、少数一致・該当なしの全件走査 |
| #10 | [履歴](sl-010-history.md)、画面での比較・復元・複製、競合、URL 維持、秘密や回数を巻き戻さないこと | 実 D1 で過去版を含めた復元 |
| #11 | 期間、[主 URL と別名の上限共有](sl011-usage-limits.md)、1 回確認、再送・非消費 | 厳密な制限は無効。実 D1 の並行試験・容量確認が必要 |
| #12 | [CSV・JSON・テキスト取込](sl-012-text-import.md)、入力内重複、[ページ・選択分の出力](sl-012-page-export.md)、一括変更と部分再試行 | 既存 DB との重複判定、全検索結果の出力、再読込をまたぐ再開 |
| #13 | 集計失敗時の転送継続、[再集計](sl-013-analytics-db.md)、[品質・比較・リンク別 UI](sl-013-admin-analytics.md)、JSON | 実 Analytics Engine、定期取得・継続運用、追加の詳細分析・CSV |
| #14 | [公開 URL の QR](sl-014-qr.md)、装飾・再発行、PNG・SVG と読み戻し | カメラ実機、QR 専用別名との画面連携 |
| #15 | [外部取得前の拒否判定](sl-015-outbound-policy.md)、[Jobs・OGP](sl-015-metadata-jobs.md)、手入力優先と再送 | 実接続先の固定・再検証、DNS 再束縛、Queues。外部取得は無効 |
| #16 | [確認済みドメインでの別名](sl016-domains-aliases.md)、主 URL 保全、共通 ID・上限・集計 | 実ドメイン追加、DNS と TLS の検証 |
| #17 | [先頭一致、既定値、シミュレーター](sl017-redirect-rules.md)と転送の一致、制限との競合拒否 | 実エッジの属性・負荷。既定無効 |
| #18 | [保護画面](sl018-password.md)、CSRF、非開示、共有試行上限、ローカル workerd のハッシュ | 実 Worker の CPU 予算と分散試行防御。無効を維持 |
| #19 | [403 と 404 の区別](sl-019-health.md)、再試行・履歴・手動確認、公開を自動停止しない | 実ネットワーク、定期実行、通知、予算、実権限 |
| #20 | [合成 Webhook](sl-020-webhooks.md)、HMAC、鍵暗号化・更新、重複・遅延、履歴・再送 UI | 実キュー・送信、期限・上限到達イベントの生成。クリック通知も無効 |
| #21 | 旧 PoC のローカル復元のみ | **保留**。世代別の暗号化保管、鍵分離、使用量通知、隔離復旧。自動復元・課金なし |
| #22 | [CLI](sl-022-cli.md) の合成認可、資格情報管理、リンク操作、JSON、QR | 実 OAuth、各 OS の秘密保管と更新・失効 |
| #23 | [専用 MCP](sl-023-mcp.md)、Streamable HTTP、署名再検証、Admin RPC、読取・QR、両側で許可した作成 | 厳格な実 OAuth と Codex での実操作。既定無効 |
| #24 | 操作ログと未許可操作の拒否 | **保留**。主体・版・期限を固定した pending_actions、管理画面承認と一度限りの執行が未実装。高リスク操作は非公開 |
| #25 | [Apple 共通と iOS](sl-025-ios.md)、共有拡張、App Intents、署名なし Release ビルド | 実機 Safari・再認証・署名・長期配布 |
| #26 | [Raycast・MV3](sl-026-browser-raycast.md)、Edge 向けビルド、Chromium の合成操作 | 各ホストの実 OAuth、redirect 互換性、実ブラウザーと Raycast |
| #27 | [macOS](sl-027-macos.md) の標準サービス、メニューバー、SwiftPM | 実 OS サービスと Keychain、継続使用、配布 |
| #28 | 既存 PR 統合、独立レビュー、回帰、引き継ぎ | **保留**。各依存の受入、日常利用、正式リリース判断 |
| #29 | [ADR-088](../adr/ADR-088-mcp-domain-naming.md) の案 D で過去に隔離 TLS・SAN、Codex から 1 回の状態読取 | **保留**。独立性・更新・撤去条件、厳格な OAuth と命名の採用判断 |

## 独立レビューと再検証

実装担当とは別の 3 者が、データ整合性・移行、認証・MCP、管理画面・公開転送をそれぞれ静的にレビューした。初期登録とビルド証跡の不足、Bearer と audience の検査、Web 配信と RPC の共存、ルールと保護の競合、制限解除後の処理、署名付き画面での追加 JS 読込を修正。実装 `1ef80ec` の再確認で統合を止める指摘は残らず、追加要望の 1 万件の画面試験を `bfee346` に収録した。これは GitHub の承認や実環境の受入ではない。

- [クリーンな checkout での検証手順](sl-008-build-evidence.md)で型検査、ビルド、テスト、Chromium、入力ダイジェストを確認する。実行対象の SHA、件数、CI の URL は統合 PR に記録する。追加で `pnpm audit`、`pnpm --filter @shoug-link/browser-extension run build:edge` と同パッケージの `test:browser`、`node apps/admin-worker/test/search-perf.mjs` を実施。
- 外部接続を遮断したローカル Miniflare D1 と workerd で Core 16 件を適用。予約と再送、削除済みタグの拒否、別名、権限失効、保護設定のロールバックを検査した。100 並行の GET で上限 10 に対し成功 10、同じ確認 POST 100 件で成功 1。Jobs の二重取得防止・手動優先・保護解除、監視・署名付き配信、独立した署名検証と Web 同居時の RPC 往復も確認した。
- 320 / 1280 px の署名付き Chromium で、1 万件の分類フィルターと更新順を同時に使い、2 ページの 100 件を独立した SQL と比較した。追加画面の有効・無効 8 通りのビルドも検査した。端末実機とリモート D1 の挙動は含まない。

## マージと公開の判断を分ける

1. 統合 PR の先端・main・元 PR の更新有無、未解決の指摘とチェックを再照合する。先端変更時は差分レビューと影響範囲の検証を更新する。承認を得るまで Draft を維持し、main マージ、自動マージ、元 PR や Issue のクローズを行わない。
2. **Cloudflare Managed OAuth の既存 PoC は厳格条件を満たさなかった。代替 issuer は未承認。** 正式環境の過去の記録では Web 本人照合が一度成功した。API は動的登録 201、PKCE 交換 200 の後で本人照合が 401。失効要求が 200 でも後続の 400 だけでは失効を実証できない。最終記録は Web・API・本人照合ともに無効。別の隔離環境での一度の読取を代用しない。[Access の検証](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)と [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/) の仕様に照らし、固定主体、専用 audience、PKCE・resource、更新・失効、Web・API・MCP 間の誤用拒否と迂回防止を実環境で確認するまで保留する。
3. 以前の正式 Core は 0001〜0005 のみ。ツリー `1c0baea33b99dcdee2d53a4a6c3482325de50732` の 5 ファイルは不変。統合版には追加の 0006〜0016 と別 DB 用の Analytics 0001 が必要。適用済み SQL の変更・再適用は禁止。現行の履歴、空状態、対象、[バッチの原子性](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)、競合、復旧、負荷を承認済みの隔離環境で検証する。旧構成には統合版をそのまま配備しない。
4. 互換性に問題があれば書込と新機能を止め、予約、回数、資格情報、ルール、未処理ジョブを保持する。制限・保護・ルールを解釈できない旧 Redirect に戻さない。DB の巻き戻しや復元を自動化しない。実 Access・OAuth・DNS、外部送信、課金、既存環境への配備をこの統合で変更しない。初回公開と対象リリースの承認は別途必要。
