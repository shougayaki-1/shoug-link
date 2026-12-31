# SL-013 解析用 D1 の期間集計

小規模環境では以下のスナップショット経路ではなく、[匿名カウンター直結の運用](../operations/personal-analytics.md)を使う。混在させない。

[転送イベント v1](sl-013-redirect-events.md)を日ごとに再集計する。Core と別の D1 に対して `packages/analytics-db/migrations/0001_rollups.sql` を使う。ひとつの環境・データセットにつき専用の DB が前提。実 D1 や Analytics Engine には接続していない。

## 書き込み契約

`@shoug-link/analytics-db` の `replaceAnalyticsDay(db, snapshot)` はリンク単位の追記用ではない。呼び出し元は日本時間で対象日全体のデータを一度だけ含むスナップショットを用意する。連続したページをまとめる場合も、同じ行を複数ページから二重に渡さない。同じ内容の別アクセスは区別できないため、列値での重複排除はしない。

- `date` は日本時間の YYYY-MM-DD。00:00 以上、翌日 00:00 未満。時刻と `observedAt` は UTC エポックミリ秒。後者は抽出対象の観測時点で、書き込み到着時刻と区別する。
- `coverage` の complete は日末まで抽出が成功した場合だけ明示する。途上・一部欠落は partial。未取得は missing と空配列。完全な抽出でも転送イベント自体の配送や訪問者数は保証できない。
- `samples` の各要素は timestampMs、sampleInterval、indexes、blobs、doubles。Analytics Engine の [各行の _sample_interval](https://developers.cloudflare.com/analytics/analytics-engine/sampling/) を sampleInterval に渡す。件数とボット推定数には個別の倍率をかけ、verified と likely をボット推定に含める。unknown は人間と断定しない。
- `allowedReferrerDomains` は転送側と同じ承認対象のドメイン名。未設定時は unknown 以外を other にまとめる。日次仮名 ID は省略扱いの unknown のみを受け入れ、ユニーク推定は null。任意の識別子や URL を表示・保存しない。
- [D1 の batch](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) で日次・時間別・単一次元・品質・実行記録・チェックポイントを同一トランザクションで置換する。観測時点が同じか過去、または既存より低い品質は `applied: false` になり、前回結果を壊さない。呼び出し元では再取得の失敗を別途監視する。チェックポイントは完了済みの最大排他的終端。間の欠測は品質テーブルを参照する。

## 読み出し契約

`readAnalytics(db, {from, through, linkId?, hourly?, dimension?})` は日付両端を含め最大366日。日本時間で日付を区切り、時間別の hour は UTC ISO8601 で返す。時間別は直近90日の範囲。毎日の状態は complete、partial、missing、未記録の unrecorded。サンプリングされた日または抽出が不完全な日で観測されなかった区間は null で、完全・非サンプルの場合だけ0を補う。日別と時間別に品質を明示する。次元ごとに上位200件までで、超過時は truncated。集計の解釈には必ず同時に返される日別の品質を含める。認証は呼び出す管理API側で別途必須。

## 検証条件と上限

- Node 24.12.0、pnpm 10.34.10、メモリーSQLite。時刻の境界、異なるサンプリング倍率、別名、遅延到着、同一 SQL の再送、最終段の例外によるロールバック、欠測と明示ゼロ、異常入力、表示上限を確認。転送側の実装から合成イベントを作り、バインド内容も検査した。
- 1日最大1万サンプル、倍率1〜100万の整数、集計後の合計1万行をローカル上限とする。250リンクの1万件を集計し、高カーディナリティで予算を超えた例はDB変更前に拒否。1万リンクがすべてアクセスされた場合はこの上限を超える。単一次元ごとに保存し、次元の直積は作らない。
- [D1 の上限](https://developers.cloudflare.com/d1/platform/limits/)を考慮して、バインドは1000集計行単位。無料枠の実アカウント残量、CPU、書き込み量、長期容量の実測と、取り込み前の予算判定、実環境での D1 挙動、90日超の物理削除は未完。取得ジョブ、管理API、UI、定期実行には未接続。実際の利用はこれらを検証してから判断する。
