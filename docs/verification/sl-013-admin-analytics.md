# SL-013 管理APIとアクセス分析

2026-12-26、[解析用D1の期間集計](sl-013-analytics-db.md)の上に、分析結果を読む経路と画面を追加した。配備・バインディング・権限付与・機能有効化は行っていない。

## 読み出し

外部 API は既存の OAuth と Access 署名検証、Web 内部 API は別 audience と同一オリジンの署名済みセッションを使用する。両方とも Core で有効な所有者と `analytics:read` が必要。リンクの特定や上位表示には `links:read` も必要。Analytics D1 の読み出し前後で Core の同一主体・権限・期限を確認し、途中失効時は結果を返さない。応答は no-store。集計には転送先や生の訪問者情報を追加していない。

各 GET は `/api/v1` または `/internal/api` 配下。日本時間の開始日 `from` と終了日 `through` を YYYY-MM-DD で指定する。両端を含め最大366日で、本日より先は指定不可。時間別は当日を含む直近90日まで。対応するクエリ以外の追加・重複を拒否する。

| 経路 | 内容 | 任意パラメーター |
| --- | --- | --- |
| /analytics/overview | 日別の推定数と品質 | dimension、hourly |
| /analytics/timeseries | 時系列 | hourly |
| /analytics/dimensions | 指定した内訳の上位200件、dimension 必須 | なし |
| /analytics/top-links | 転送数の上位50件、同数は ID 順 | なし |
| /analytics/quality | 日別の抽出状態とサンプリング検出 | なし |
| /links/{id}/analytics | ID 指定のリンクに限った集計 | dimension、hourly |

上位件数を超えた場合や、上位リンクを Core と照合できず除外した場合は `truncated` を返す。地域・端末・ブラウザー・OS・参照元・ルール・公開 URL・短縮ドメイン・転送時の版・ボット判定に対応。参照元はドメイン単位。具体的な JSON 契約は `@shoug-link/admin-contract/analytics` と OpenAPI で共有する。

## 画面と安全な停止

- `/analytics` と `/links/{id}/analytics` は Web API と分析画面の両設定が有効な場合だけ導線を表示する。既定は無効。管理 Worker の `ANALYTICS_API_ENABLED` が文字列 true でなければ、または専用の `ANALYTICS_DB` がなければ、認可された要求にも 503 を返す。UI では再試行を案内し、件数を推測しない。
- 初期期間は昨日までの7日。期間・内訳・時間別・前期間比較を URL に反映し、検索語はナビゲーション履歴に保存しない。集計と推移は日本時間。未観測と明示ゼロを区別し、日別の状態とサンプリングを表示する。日次ユニークと人による転送数は不明として扱う。
- 表示中の集計データを端末内で JSON 保存できる。サーバー側の非同期エクスポートや `POST /analytics/exports` は含まない。切り戻す場合は分析用の Web ビルド設定 `VITE_ANALYTICS_ENABLED` と管理 Worker の分析用設定を未設定に戻す。既存集計や Core の設定を削除しない。

## 確認範囲

Node 24.12.0、pnpm 10.34.10。ワークスペースの型検査・ビルド・テスト128件、ブラウザー27件が成功。合成 JWT、Hono、Core と解析用の独立したメモリー SQLite で抽出状態、権限失効、異常データ、不正な期間、集計の境界・上限を検証した。ブラウザーは一時証明書のループバック HTTPS で合成署名とセッションを検証。1280px のライトと 320px のダーク、端末側のタイムゾーンは日本国外。無効時の導線非表示、未設定時の再試行、集計値、欠測、比較、時間帯、週別、リンク検索と上位からの遷移、再読込、JSON 保存、横はみ出しを確認した。実 Access、外部 OAuth、リモート D1、Analytics Engine 取得ジョブ、実機や本番相当負荷は検証待ち。

再開時は `pnpm check`、続いて `pnpm --filter @shoug-link/admin-web test:browser` を使用する。実環境は既存の認証・承認・無料枠の検証が必要。
