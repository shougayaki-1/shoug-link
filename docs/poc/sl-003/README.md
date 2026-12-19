# SL-003: D1 の整合性・使用枠・復旧 PoC

参照: [Issue #3](https://github.com/shougayaki-1/shoug-link/issues/3)、[DB設計](../../design/03-database.md)、[運用設計](../../design/07-delivery-operations.md)。実測日 2026-12-19（JST）。

## 1. 実測済み: 隔離 SQLite

リポジトリのルートから `python3 -B docs/poc/sl-003/sqlite_poc.py` を実行。Python 3.12.16 / SQLite 3.55.0、標準ライブラリのみ。通信先、実リンク、認証情報は不要。実行毎に新しい一時DBを使って終了時に破棄する。

- 合成10,000件。公開URLの有効・削除済みの両方で同じ (domain_id, normalized_slug) を新規リンクに割り当てられず、先に挿入したリンクや付随履歴も取り消された。異なるドメインでは同じslugが使用可能。
- 版一致の編集に履歴とイベントが各1件。古い版による更新0件では両方増えず、試験用のイベント重複で失敗した更新も版や履歴を残さない。一案として更新対象行に作用するトリガーを比較。製品の最終トリガー、監査主体、実認可や冪等性の完成ではない。
- 100個の独立接続による競合3回。残り10枠に対し各回正確に10成功、90非消費、最終値10。削除済み、適用前、期限ちょうど、版違いの非消費も確認。
- 3本のインデックス内検索を `EXPLAIN QUERY PLAN` で確認。SQLite論理領域（page_count × page_size; WAL除外）1,896,448B。
- 合成seed 中央63.72ms、100クライアント送出・待ち合わせ込み壁時計 中央225.26ms、SQL書き出し位相 中央51.75ms、SQL取り込み位相 中央103.14ms。SQLダンプ2,177,065B。これらは局所参考値で、WorkerのCPUやP95、D1の行課金、アカウントの収容数、復元RTOは測定していない。
- SQLダンプを別の新規SQLiteへ取り込み、全行・スキーマ一致、整合性・外部キー確認、墓標・消費枠を再検査した。古いスナップショットでは作成済み予約が消え、消費数が10→0に戻ることも再現した。整合性検査に通るだけでは復旧完了にしない。

## 2. 現行公式仕様と次の実測項目

| 項目 | 公式仕様（2026-12-19確認） | PoCで採る証拠 |
|---|---|---|
| バッチ | [D1 binding](https://developers.cloudflare.com/d1/worker-api/d1-database/) は順に単一トランザクションで実行。失敗時は一式ロールバック。バッチにSQLの明示トランザクション制御を含めない | ローカルD1で準備済みSQLの実 `batch()`、失敗後の各表の差分。0件更新は成功応答なので履歴・監査・outboxへの無条件後続INSERTを禁止 |
| 無料枠 | [D1 Pricing](https://developers.cloudflare.com/d1/platform/pricing/) / [D1 Limits](https://developers.cloudflare.com/d1/platform/limits/): 500万行読/日、10万行書/日、00:00 UTCリセット、10 DB、各500 MB・合計5 GB。1 queryあたり100 bind。1 Worker呼び出しあたり50クエリで、batch自体は1として数えるが行数計上は別 | 各クエリのメタデータ `rows_read`・`rows_written`・`size_after`、アカウントの空き枠（承認済み実環境のみ）。インデックス更新分とバッチ内部を含め観察 |
| CPU・負荷 | [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) Workers Free 10 ms CPU・10万リクエスト/日。[D1 Analytics](https://developers.cloudflare.com/d1/observability/metrics-analytics/) SQL処理時間はキュー等を含まない | 10,000件seedで公式D1ローカルバインディングの100並行。同一条件で成功、通常不成立、過負荷・その他エラーを別集計、クエリメタ値と壁時計を分離。実環境のCPUと課金メトリクス、P95は承認後のみ |
| 復旧 | [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) Free 7日・既存DB上書きで、別DBへforkは不可。[Import/export](https://developers.cloudflare.com/d1/best-practices/import-export-data/) のSQL export/importは別経路 | 本番でのTime Travel試行や自動復元は禁止。まずローカルの新規DBへSQL復元して予約・版・消費数を照合。承認後に隔離環境のみで提供サービス固有の手順を検証 |

**復旧ゲート**: 予約・消費の巻戻り範囲が独立した完全な証跡と照合できない場合、予約系の書込みを停止し、消費制限リンクは案内または停止。履歴のないURLの再発行、カウンターの推定引継ぎ、既存保護の自動解除は行わない。Time Travelと長期バックアップは期限・保存先・オフプロバイダ鍵運用が異なる。必要な同時点の証跡を設計してから別環境で復旧演習し、RPO24h/RTO1hはその際に判定する。実DBおよびR2未使用。

## 3. 進むための条件

- #1のworkspace、Node・pnpm固定、CIの用意に合わせる。fixtureは製品のWorker/本番migrationsに入れない。
- [MiniflareのD1 API](https://developers.cloudflare.com/workers/testing/miniflare/storage/d1/) でローカル一時DBのみ。Cloudflareログイン、remote binding、デプロイ、実ID、課金なし。今回のPRにMiniflare本体・実行スクリプトは含まない。隔離環境から公開レジストリへの名前解決ができず、導入・実行はしていない。ランタイムが揃ったら、準備済みSQLの本物のローカル `D1Database.batch`、競合、メタ値、別DB照合を試験する。
- 100並行での受入はSQLite版でのみ確認済み。D1ローカルとDev/Staging上の実サービス、バックアップ完全性・運用負荷、実稼働制限機能は未検証。#3は開いたまま、重複/ゼロ更新/復旧結果は #4, #10, #11, #21 の設計入力にする。

