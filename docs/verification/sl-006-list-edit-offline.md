# SL-006: 一覧と通常設定編集の隔離合成証跡（2026-12-25）

- Base: #36 `b56480f6c5359c4a232a706aee1d9c058b93eb4a`（#35に積層、develop `a94e039bd1b3fa6425f58d0f8f278e3f7678f147` を含む）。#35 migration / #37 redirect / #38 Web quick-create は変更しない。公開、実Access、クラウドD1、UI接続は未実施。
- 確認した公式仕様：[D1 Prepared statement methods](https://developers.cloudflare.com/d1/worker-api/prepared-statements/)、[D1 Database / batch](https://developers.cloudflare.com/d1/worker-api/d1-database/)、[Query a database / Conditional atomic updates](https://developers.cloudflare.com/d1/best-practices/query-d1/)（2026-12-25確認）。パラメータ化・`all()`による一覧と一つの条件付きUPDATE、複数の依存副作用をbatchにまとめる方式を採用。クラウドD1の実挙動をSQLite合成だけで証明したとはしない。
- 依存版・lockfile不変。Honoの実HTTPリクエスト、合成署名、Node 24.12.0のメモリーSQLiteに同期バッチ/rollbackを模したアダプタを使用。既存fixtureと実トランザクションの制約を維持。NodeのSQLiteは実験機能として警告が出る。
- 一覧の既定除外・ゴミ箱・上限/同時刻tie-break・検索/条件とcursor固定・権限喪失を、編集のCAS/元結果再読戻し・明示null・二重同時送信・異なる競合・二重権限・不正ヘッダー・無効宛先・削除済み・後段失敗の全面rollbackを確認。元の版の差分・監査・outboxとURL予約が保持されることを回帰で確認。設定や認可は実データなし。
- 既定OFF / Managed OAuth/Accessアプリ・認証済みownerアドミッションの現実確認は #2 と別承認。まだSDK、Cookie＋CSRF 内部API、実Web一覧編集、全検索filter/ソート、削除復元の外部HTTP、レート制御、Cloudflare/D1 staging/本番配備は未実施、リンクや業務の実データは使用しない。
