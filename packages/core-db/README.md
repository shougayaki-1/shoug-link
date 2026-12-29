# Core DB（SL-004、独立Draft）

D1を唯一の正本とする内部リポジトリ。外部公開や認証は行わない。バインディングを認証済みAdminの内部境界から受け取り、呼び出し側が認可・必須入力・HTTPエラー変換を行う（#6）。この実装をD1やAuthの認可境界そのものとは扱わない。

- SQLは `migrations/0001_identity.sql` → `0002_links.sql` → `0003_effects.sql` → `0004_principal_permissions.sql` → `0005_classification.sql` → `0006_live_aliases_per_link.sql` の順で追加。移行適用、初期ドメイン登録と承認は本PRの対象外。合成以外の初期値なし。分類対応Workerの利用前に0005まで適用する。任意の過去版復元では旧版に記録されていない分類を維持する。0006 は未削除の別名をリンク単位で読むための部分索引。既存の URL 予約や版の内容は変更しない。
- SQLだけがDDL正本。#3のローカル結果から、予約、一致版、履歴、監査、Outbox、冪等応答を同じD1 `batch()` で扱う。直前の書込み件数が0なら、後段の主URL変更とスナップショットを生成せず、後続イベントも増やさない。通知配送やOutbox消費は別。
- 主URLの予約キーは `(domain_id, normalized_slug)`。削除時は墓標を残し、同一リンクの復元だけがそのURLを戻す。停止中に削除したものは停止へ戻す。通常の物理削除と予約キー移し替えはDBで拒否。6文字は偏りのないランダムな小文字英数字。カスタムslugの暫定の実装契約はASCII英数字先頭・全体1〜64、英数字とハイフン・アンダースコア、大小同一。製品の予約語拡張は #5/#6 と同期する。
- 通常の作成と復元に外部通信・DNS検索はない。既知の短縮ドメインを宛先にする作成は拒否。公開転送のホスト照合、将来追加したドメインとの衝突対策、遷移状態/キャッシュは #5/#16 の別契約。
- Drizzleの導入および型整合は未実施。このDraftは依存を増やさず、既存採用を変更するADRでもない。本番利用前に承認済みの固定依存でDrizzleモデルとSQLを照合する。通常編集の狭い範囲（宛先・タイトル・説明・active/paused・期間・お気に入り・分類）は #6 のAccess本人限定原子操作を追加。`links:read` と `links:update` の両方、現在revisionと生存予約、宛先ループ・activeドメインを同じUPDATE内で照合。成功時だけ履歴・監査・outbox・冪等結果をバッチで作成。削除済みの編集は拒否。#6専用 `adminTransition` は `links:read` + `links:delete` または `links:restore` の固定Access所有者・DB時刻expiry・強い対象revisionをバッチ内で照合し、既存の論理削除/復元と予約永久保持の契約を外部入口へ接続する。以前の非Access `transition` は変更しない。復元時は元active/paused、同一の主予約の墓標、現在のdomain・宛先自己ループを再確認し、不明は新規予約で代替しない。

## 検証
`pnpm check`: 型・ビルド、Node内蔵SQLiteでの7件（SQL、論理削除、競合、復元、並行冪等化、後段エラーのロールバック、既存行を保持する段階移行後の復元）。SQLiteのbatchラッパーはテスト専用。

`test/local-d1.mjs`: #34と同等のループバック限定・一時データのみ・空環境の隔離で、既存のWrangler同梱Miniflareの絶対エントリを引数に手動実行する。実際のローカルD1バインディングで同一キーの作成、墓標干渉の拒否、古い版の拒否、同じ予約の復元、各副作用の件数を確認。自動CIからは呼ばない。

クラウドD1の本番挙動、利用枠、復旧は未検証（#3の依存は継続）。リリース・本番・Stagingへの適用、公開エンドポイントの追加は行わない。

## 隔離復旧時の Core と Analytics の照合（#3、#21）

日次の世代点検、使用量の警戒、障害時の停止と再開の判定は[運用手順](../../docs/operations/recovery.md)を参照。

合成データだけで訓練するには、リポジトリのルートで `node packages/core-db/scripts/drill-recovery.mjs` を実行する。引数は不要。[訓練の内容と実測](../../docs/verification/sl-021-recovery.md)を参照。

既存の複製を照合する場合は、各 DB とも同じ移行版の、書き込みを停止した信頼済みのローカル SQLite スナップショット2個を指定する。リポジトリ外で保管し、照合中も変更しない。各ファイルは単独で完結した複製を用意する。ハードリンク、`-wal`・`-shm`・`-journal` が隣にある場合は停止する。これらのファイルを手で削除したり、稼働中の DB 本体だけをコピーしたりせず、SQLite のバックアップ機能などで改めて取得する。

取得元と隔離先のファイルを Core は `SOURCE_COPY` と `RESTORED_COPY`、Analytics は `ANALYTICS_SOURCE` と `ANALYTICS_RESTORED` にそれぞれ指定する。リポジトリ直下で括弧を含めて実行する。両方の結果が `Core=0 Analytics=0` のときだけ、全体の終了値が0になる。

```sh
(
  core_result=0
  analytics_result=0
  node packages/core-db/scripts/check-recovery.mjs "${SOURCE_COPY-}" "${RESTORED_COPY-}" || core_result=$?
  node packages/core-db/scripts/check-recovery.mjs --analytics "${ANALYTICS_SOURCE-}" "${ANALYTICS_RESTORED-}" || analytics_result=$?
  printf 'Core=%s Analytics=%s\n' "$core_result" "$analytics_result"
  [ "$core_result" -eq 0 ] && [ "$analytics_result" -eq 0 ]
)
```

終了値0は指定した DB の現行の移行SQLと一致するスキーマ、整合性・外部キー検査、主キー順の全業務行の一致を示す。Core では Outbox の内部行番号、Analytics では品質とチェックポイントも比較する。D1管理用の `_cf_METADATA` と `_cf_KV` は確認済みの表定義と完全一致する場合だけ業務行の比較から除外する。想定外の列や追加トリガーがある場合は停止する。`d1_migrations` の表は比較対象外。移行履歴は別途確認する。同じファイル、欠損、読取失敗、不一致では終了値1。復旧や送信の開始は行わない。

Core の全業務行が一致したら、停止中・削除済みを含む各リンクに主URLの予約がちょうど1件あるかも確認する。`invalid primary URL reservations (affected links=N)` は、両方の複製でこの条件を満たさないリンクが N 件あることを示す。別名は主URLの代わりにならない。**発行・転送の再開を保留し、独立した予約記録と別の正常世代を調べる。** リンクと予約が一緒に消えた場合や、誤った主URLが1件だけ残る場合は、この件数検査だけでは判定できない。

行の差異は該当する全テーブル名だけを表示する。古い保存元との一致だけでは、その後の予約や消費の消失を判定できない。停止時点まで独立に保全した最新の正常な Core 複製がある場合は `SOURCE_COPY` にそれを指定して再度照合する。`public_urls` は削除済みの別名も予約され、`link_usage_limits` と `links` はそれぞれ制限中の消費と制限を外した後の消費を保持する。差異の説明がつかない場合や証跡が欠ける場合は、発行も対象の転送も再開しない。

Wrangler 4.63.0のローカル合成試験では、0005から0016へ移行した1万リンクのSQLを空DBへ直接戻すと folders の作成前に links の挿入が失敗した。隔離先で元と同じDDLを先に適用し、参照先から順に投入した。階層は親を先に扱う。再出力したSQLが同一でも、outbox_events の rowid が5,9から1,2に変化した場合、同時刻の購読境界 after_rowid=5 を越えるイベントが1件から0件になった。

そのため保全時点でイベントIDとrowidの対応を同一スナップショットから保護して保存する。SQLだけから番号を推定しない。番号を維持した隔離先では23表の照合が成功した。番号対応を証明できない場合は配信停止を維持する。照合後も鍵の復旧、外部で処理済みの配信との突合、復旧点以降の予約・消費の確認と再開承認が必要。ホスト版の復旧は未検証。
