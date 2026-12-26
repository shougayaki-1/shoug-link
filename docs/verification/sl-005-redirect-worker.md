# SL-005 Redirect Worker のローカル検証

[#4 Draft PR #35](https://github.com/shougayaki-1/shoug-link/pull/35) の
`e7c0443fc643176c48600dcec9fa05710077606b` が基点。Worker の入口は
`apps/redirect-worker/src/index.ts` の既定エクスポート `fetch`。
`CORE_DB` バインディングから #4 の `domains`、`public_urls`、`links` を読み取る。

- 公開 GET/HEAD は検証済みの active ドメインと ASCII の単一 slug に限る。slug は #4 と同じく小文字に正規化する。未知・非公開ホスト、未知 slug、未提供の予約済みサービスパスは 404。slug の処理は GET/HEAD を受け付け、その他のメソッドには 405 と `Allow` を返す。
- 停止・削除・無効化された URL と公開期間外のリンクは 410。開始時刻は含み、終了時刻は含まない。DB 障害、無効な保存先、登録済み短縮ホストへの転送は 503。有効な通常リンクは 302。全応答に `Cache-Control: no-store`、`Referrer-Policy: no-referrer`、フレーム埋め込み拒否、`nosniff` を付ける。HSTS は有効化しない。
- DB を毎回読み、HEAD は本文なしで応答する。閲覧による DB 書き込みはない。既定の query policy は受信したクエリを破棄し、保存先のクエリとフラグメントを保持する。通常転送では fallback を適用しない。登録短縮ホスト同士の循環は pending・disabled を含むホスト照合で防ぎ、外部サイトのリダイレクトチェーンは追跡しない。302 の直前の同一 SQL 読み取りで、現行の URL 予約・版・保存先・状態・期間と短縮ホストの非該当を再照合する。2 回の読取の間の停止や保存先変更では古い Location を返さない（最終読取後まで書込みと直列化する保証ではない）。

Mac の Node 24.12.0・pnpm 10.34.10 で、固定 lockfile の依存を使い、型検査・ビルド・全テスト20件（Worker 11、Core DB 7、リポジトリ検査2）に合格した。Worker テストはメモリ内
SQLite に #4 のマイグレーションを適用して、ビルド済みの `fetch` に合成
`Request` を渡した。ネットワーク、DNS、転送先へのアクセスを使わず、HTTP 応答と
変更の反映を検査した。削除・復元は実 Core Repository を通し、停止済みのリンクが復元後も停止のままとなることを確認した。既存の lint スクリプトはなく、JS 構文と Git 差分を検査した。

#4 は未マージ。#3 のホスト D1（整合性・利用枠・復旧）と #29 の TLS/OAuth は未完。
Cloudflare Worker 上の実行、実 D1、デプロイ、CI dispatch は未実施。使用回数制限・
確認・認証付き公開リンクは後続 Issue の範囲。
Draft は依存 PR #35 のブランチを基点にし、同 PR の統合後に `develop` を基点とする。既存 CI は `develop` / `main` を基点とする PR が対象。

API の参照資料は [Workers fetch handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/fetch/) と
[D1 prepared statements](https://developers.cloudflare.com/d1/worker-api/prepared-statements/)。

## 2026-12-26 追試（PR #37 の続き）

- 設計 02・04 に合わせ、受信は HTTPS 限定（HTTP は 404）。転送先は従来通り HTTP(S)。検証済み active ホストでのみ `/` は日英の案内、`/robots.txt` は全クローラーに巡回しないよう依頼するテキストを返す。後者はアクセス制御ではない。
- 最終読取の引数を渡した直後に時計を期限まで進めると旧実装は 302。読取完了後にも期限を検査し、GET/HEAD とも Location なしの 410 になることを確認。
- Mac、Node 24.12.0、pnpm 10.34.10。固定 lockfile で `corepack pnpm run check`（型・ビルド・Worker 13、Core 7、repo 2）合格。合成 Request とメモリ SQLite の検証。実 Workers の時計・D1 遅延・エッジの HTTP 処理は未検証。
