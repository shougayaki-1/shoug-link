# SL-006: 一覧と通常設定編集の隔離合成証跡（2026-12-25）

- Base: #36 `b56480f6c5359c4a232a706aee1d9c058b93eb4a`（#35に積層、develop `a94e039bd1b3fa6425f58d0f8f278e3f7678f147` を含む）。#35 migration / #37 redirect / #38 Web quick-create は変更しない。公開、実Access、クラウドD1、UI接続は未実施。
- 確認した公式仕様：[D1 Prepared statement methods](https://developers.cloudflare.com/d1/worker-api/prepared-statements/)、[D1 Database / batch](https://developers.cloudflare.com/d1/worker-api/d1-database/)、[Query a database / Conditional atomic updates](https://developers.cloudflare.com/d1/best-practices/query-d1/)（2026-12-25確認）。パラメータ化・`all()`による一覧と一つの条件付きUPDATE、複数の依存副作用をbatchにまとめる方式を採用。クラウドD1の実挙動をSQLite合成だけで証明したとはしない。
- 依存版・lockfile不変。オフライン隔離のためCorepackからpnpmを新規取得せず、同じlockfileの既存固定依存をコピーし4packageの `tsc -p`（型・ビルド）と `node --test` を直接実行。Honoの実HTTPリクエスト、合成署名、Node 24.12.0のメモリーSQLiteに同期バッチ/rollbackを模したアダプタを使用。既存fixtureと実トランザクションの制約を維持。NodeのSQLiteは実験機能として警告が出る。
- 一覧の既定除外・ゴミ箱・上限/同時刻tie-break・検索/条件とcursor固定・権限喪失を、編集のCAS/元結果再読戻し・明示null・二重同時送信・異なる競合・二重権限・不正ヘッダー・無効宛先・削除済み・後段失敗の全面rollbackを確認。元の版の差分・監査・outboxとURL予約が保持されることを回帰で確認。設定や認可は実データなし。
- 既定OFF / Managed OAuth/Accessアプリ・認証済みownerアドミッションの現実確認は #2 と別承認。まだSDK、Cookie＋CSRF 内部API、実Web一覧編集、全検索filter/ソート、レート制御、Cloudflare/D1 staging/本番配備は未実施、リンクや業務の実データは使用しない。

## JWT有効期限と最終応答

- 署名済み `exp` は安全な整数秒であることを検証後、固定owner proofの一部としてのみ引き継ぐ。HTTP入力から期限を選べない。Workerのwall clockに加えD1の `strftime('%s','now')` を現在権限のSELECT/条件付きINSERT/UPDATEに含め、待機中に期限が切れた場合も新規書込みを開始しない。作成・編集とも、有効な変更anchorがある場合の最後のidempotency INSERTで同じ期限をもう一度照合する。不成立時はNOT NULL制約違反を起こして一括batchを全面rollbackする。この時点で権限がなくなった場合や呼出し中断/不明結果は成功表示ではないが、すでに期限内に完遂した版は復旧後の同一idempotency keyで確認可能。
- 最後のHTTP応答前にも期限を照合し、期限切れ時には古いレスポンスを丸ごと廃棄（ETag/Locationを含め引き継がない）して401。認証期限は同一操作が現在の権限を確証できる範囲を示すのみであり、Managed OAuthの即時revoke実験の代替ではない。実Clockを使い、合成署名期限がbatch前/途中の終端効果/読取後/遅延本文で到達したことを検証。
- internal outbox `link.edit` は既存Coreの`link.create/delete/restore`同様の内部名。将来 #20 が公開Webhookの `link.updated` 等への明示mapping・署名/投影/再送を実装するまで外部イベント契約にはしない。

## DELETE/restoreの追加（#6、2026-12-25）

- 正本：#6の「作成/閲覧/更新/削除/復元、If-Match・冪等性・別audience拒否、権限検証」、`docs/design/04-api-security.md` の `DELETE /links/:id` / `POST /links/:id/restore` と個別 `links:delete` / `links:restore`、`packages/core-db/README.md` の墓標・同じ予約へのみ復元する既存契約。旧 #36 exact `46605b0efedee408d9f52a6878de03d3c1658899` 直系、develop `a94e039bd1b3fa6425f58d0f8f278e3f7678f147` 含有。
- 既存外部Access middleware、DB時刻/最後のbatch期限gate、read + operation明示権限、If-Match、Idempotency-Keyと不変版応答を共通利用。旧内部transition・マイグレーション・公開redirect #37 / UI #38 は無変更。物理削除・普通のPATCH/別slug付替え不可。論理削除は主予約のenabledを落とすだけで全予約の同じID/domain/slug/linkが残る。#37公開候補の `links.status='active'` / `deleted_at IS NULL` 判定を静的照合した（実redirectとの結合動作は未実施、別名の追加・編集も未実装）。
- 復元は同じ墓標、同じ版・元active/paused、有効化済みdomain、現在の宛先自己ループ除外をCAS内で確認。条件不一致・失効・競合・終盤outbox/expiry失敗時はリンク/予約/監査/outbox/履歴/冪等結果の全部をrollback。内部イベント `link.delete`/`link.restore` は将来 #20 の公開webhook契約へ明示的にmappingするまで内部だけ。
- Hono実ルート・合成署名・メモリーSQLiteで、論理削除/復元と同じURLの維持（架空aliasの予約IDも維持）、削除済みの既定list/ゴミ箱、削除済みPATCH拒否、元版の再読戻し、使用権限分離/失効、古い・欠けたetag、body/query拒否、復元先domain無効・自己ループ、競合/late outbox rollback、実Clock expiry最終gate、非Access既存テストを確認。実クラウド・実Access revoke・外部送信・本番リリースは行っていない。
