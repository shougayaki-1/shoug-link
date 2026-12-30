# #21 合成データの隔離復旧訓練

2026-12-29、macOS arm64、Node.js 24.12.0、内蔵 SQLite 3.50.4、pnpm 10.34.10。
Core 0001〜0016、Analytics 0001 を別々に適用した。
実データ、環境の資格情報、ネットワーク、既存 DB は使わない。

```sh
node packages/core-db/scripts/drill-recovery.mjs
node --test packages/core-db/test/recovery.test.mjs
```

訓練コマンドは引数を拒否する。通常終了時と例外時に専用の一時ディレクトリの削除を試み、結果を表示する。
終了値0は、以下の復元と異常検出の両方に成功したことを示す。

## 観測した結果

1. 合成リンク1万件、削除済みの別名、利用制限、間隔を空けた Outbox の行番号、集計品質が一部欠測の Analytics を用意した。
   両方とも WAL にデータが残った状態から [SQLite Backup API](https://www.sqlite.org/backup.html) を
   [Node.js の backup](https://nodejs.org/download/release/v24.12.0/docs/api/sqlite.html) で呼び、単独で開ける複製を取得した。
2. 実行ごとに [Web Crypto](https://nodejs.org/download/release/v24.12.0/docs/api/webcrypto.html) で取り出し不可の一時鍵を生成した。
   AES-256-GCM で DB ごとに別の初期化ベクトルを使い、DB の種別と共通のマニフェストを認証対象にした。
   マニフェストには世代、取得時刻、各 DB の最終移行名、バイト数、SHA-256 を記録し、鍵はファイルに書き込まなかった。
3. 別の鍵、暗号文の変更、Analytics を Core として開く操作、マニフェストの変更、指定と異なる世代を拒否した。
   両方の復号、世代・サイズ・チェックサムの確認後にだけ隔離先に書き出した。
   [照合コマンド](../../packages/core-db/README.md)と同じ処理で、各複製が対応する取得元と一致した。
4. 復元後も削除済みの別名の再予約は失敗し、使い切った1回制限の条件付き更新は0件だった。
   同じ時刻の Outbox で行番号5の後には1件残った。取得後の変更を合成した別時点との照合では、
   `public_urls`、`link_usage_limits`、`links` の3表すべてで差異を検出した。
5. 独立した一時領域を使うテストで終了後の残存ファイルは0件だった。
   コマンドを5回実行し、プロセス起動と合成データ生成を含む経過時間は0.22〜0.23秒だった。

## 照合時の修正

実行環境の Node.js では SQLite の TEXT を直接読むと、埋め込み NUL より後の違いを見落とした。
不正な UTF-8 も同じ置換文字に変わり得る。[SQLite の NUL の扱い](https://www.sqlite.org/nulinstr.html)を踏まえ、
TEXT だけを [hex()](https://www.sqlite.org/lang_corefunc.html#hex) で比較し、整数は BigInt で精度を維持した。
回帰テストで両方の文字列差、2の53乗を超える Outbox 行番号の差を検出した。

また、読取専用で開いても WAL モードの複製の隣に補助ファイルが生成された。
[WAL と読み取り専用 DB](https://www.sqlite.org/wal.html#read_only_databases) と
[immutable の制約](https://sqlite.org/uri.html)を踏まえ、停止済みで単独の複製に限り、
補助ファイルの有無、ファイル識別子、サイズ、更新時刻などを照合前後で確認する。
試験では補助ファイルを作らず、書き込みが WAL に残る複製は照合を拒否した。
最初から WAL を切り離された複製の完全性や、停止時点までの証跡の網羅性は、ファイル単体からは判定できない。

## 保存世代の点検

[運用手順](../operations/recovery.md)の `check-backup-coverage.mjs` に合成台帳を標準入力で渡し、条件充足は終了値0、
空の台帳や外部複製未確認は1、不正な入力は2になった。次の試験で24時間ちょうどと1ミリ秒超過、
年をまたぐ月曜始まりの週、うるう日、同日複数回取得、鍵と外部複製の未確認、重複や未来の時刻を検査した。

```sh
node --test packages/core-db/test/backup-coverage.test.mjs
```

## D1 使用量の点検

[RB-004](../operations/recovery.md) の合成例は終了値1。日次読取は警告、日次書込は P1、総容量は警告未満、
Core と Analytics の容量はそれぞれ P2 で、DB ごとに異なる確認候補が表示された。
次の試験では60・75・80・85・90・95・100%の直前と境界、上限超過、欠測、無効な入力を確認した。
使用量の取得や稼働中の処理の特定は入力者が行う。実環境の枠、外部通知や自動制御は検証対象に含めていない。

```sh
node --test packages/core-db/test/d1-usage.test.mjs
```

### 月次の確認と総容量の不整合（2026-12-29、基点 db2130c）

Context7 は月間上限のため、[D1 の日次枠と月次契約](https://developers.cloudflare.com/d1/platform/pricing/) と [R2 の保管量・操作区分](https://developers.cloudflare.com/r2/pricing/) を公式資料で確認した。[月次の記入例](../operations/recovery.md#月次の費用確認)は合成の机上確認。D1 の日次点検から月次費用を推定しない。実際の契約・使用量・料金の照会や変更は行っていない。

時刻付きの合成例で、総容量の使用量を欠測から799に変えると、小計95%相当の警戒が消えていた。修正後に標準入力で、欠測なら `lowerBound`、100・799なら `inconsistent:true` と `subtotalAdvisory`、950なら総容量の残り50を確認した。矛盾がある場合は残量を表示せず、総容量の入力値に基づく警告と再計測の目安を分けて表示した。

`node --test packages/core-db/test/d1-usage.test.mjs` は13件成功。時刻違い・古い値・未来・時刻の欠落・上限不明を小計の警戒根拠に使わないことを含む。Node.js 24.12.0、pnpm 10.34.10 の `pnpm check` は合成 CLI のループバック通信を許可した環境で345件成功した。

## 入力の取り違えを想定した追試

2026-12-29、Node.js 24.12.0 の一時領域で合成訓練と20件の試験（復旧9、台帳5、使用量6）が成功した。Context7 は月間上限のため、以下の公式資料を確認した。

合成台帳で同じ世代に `externalVerified` を先に偽、次に真の順で記入すると、初版では終了値0になった。日次書込でも同じ `used` に 97,000 と 12,000 を併記すると、10万行に対する P1 が消えた。[ECMAScript の JSON.parse](https://tc39.es/ecma262/multipage/structured-data.html#sec-json.parse) では後の値が残るため、[RFC 8259 のオブジェクト名の一意性](https://www.rfc-editor.org/rfc/rfc8259.html#section-4)を両コマンドで検査する。[UTF-8 の復号エラー](https://nodejs.org/download/release/v24.12.0/docs/api/util.html#textdecoderdecodeinput-options)も拒否する。重複は入れ子やエスケープ表記でも終了値2となり、入力を出力しなかった。

総容量の使用量 999 バイト、Core 600 バイト、Analytics 400 バイトで各使用率が警告未満でも、終了値1で総容量の再計測を求めるようにした。総容量の警告がすでに P1 の場合はそれを維持し、片方が欠測でも判明した部分だけで不整合が分かれば表示する。現行の照合コマンドに移行 0005 までの合成 Core を2つ渡した場合は、旧版同士でも `schema mismatch` と終了値1を確認した。

## 計測時刻と期限の追試

2026-12-29、Node.js 24.12.0。上記の台帳6件と使用量11件の試験に成功した。Context7 の月間上限により、[D1 の日次枠](https://developers.cloudflare.com/d1/platform/pricing/)、[容量上限](https://developers.cloudflare.com/d1/platform/limits/)、[ECMAScript の UTC 表記](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.prototype.toisostring)を公式資料で確認した。許容秒数と使用量は合成例で、実際の計測遅延や契約の検証は行っていない。

- [時刻付きの例](../operations/recovery.md#計測時刻付きの点検)を標準入力で実行し、残り15行と、実測総量が欠けた状態での下限95%（P1）、終了値1を確認した。同時刻で全5項目を10〜20%にした例は終了値0。時刻だけを足した入力や不正な UTC は値を出さずに終了値2となった。
- 判定を 00:01:00 UTC に固定し、23:59:59.999 の読取は前日、00:00:00 の書込は当日、同じ前日の容量は許容120秒以内と判定した。許容30秒では30秒ちょうどを採用し、1ミリ秒の超過と未来を区別した。古い値や時刻が1ミリ秒異なる値は同時点の小計から除外した。
- 2024-02-29 03:04:05.678 UTC の確認済み世代と翌日の未確認世代を渡すと、期限は 2024-03-01 03:04:05.678 UTC のままだった。確認済み世代がない場合は両時刻とも `null`。期限と保持期間の不足を別々に確認できた。

## 月次訓練の要約

2026-12-29、Node.js 24.12.0 で合成訓練を連続5回実行した。全回で成功メッセージの次の行に Core 0016、Analytics 0001、`failedStage:null`、`cleanup:"complete"` を確認した。[performance.now()](https://nodejs.org/download/release/v24.12.0/docs/api/perf_hooks.html#performancenow) で計測した `elapsedMs` は順に216、218、216、217、218。プロセス起動は含まない。

復旧10件、台帳6件、使用量11件が成功した。専用の一時領域を作れない場合は `prepare` と `not-created`、合成用の移行ファイルを用意しなかった場合は `seal` と `complete` で終了値1になった。いずれも成功行や例外のファイルパスを出さず、試験用領域に訓練のファイルは残らなかった。削除自体の失敗やプロセスの強制終了は再現していない。

## 日次点検と引継ぎの読み合わせ

2026-12-29 10:45 UTC、Node.js 24.12.0。合成台帳を `check-backup-coverage.mjs` に渡し、[最新世代と期限](../operations/recovery.md#最新世代と期限の見分け方)を確認した。以下の日時は UTC。

- 28日23時を検証済み、29日10時は外部複製、27日23時は鍵だけを未確認とした。未確認項目を入れ替えても出力は同じで、鍵・外部各1件、期限は29日23時、終了値1。最新世代の未確認項目は元の台帳で区別した。
- 28日10時を検証済み、29日10時を外部複製未確認とすると、期限は29日10時で `within24h:false`、終了値1。
- 12月23〜29日の毎日、12月7日・14日、1〜11月の各月末の計20世代を検証済みとした。28日だけ09時、他は10時で、最後の間隔は25時間。配列を渡す従来の点検では現在の期限は30日10時で `complete:true`、終了値0。過去の遅れは出力されない。
- 同じ台帳で [取得間隔の点検](../operations/recovery.md#取得間隔も調べる場合) を併用し、`allCapturesSince` に23日00時を指定した。範囲内の7世代から、28日09時〜29日10時だけが `overdueMs:3600000` と表示された。現在の保持判定と終了値は一致した。24時間ちょうどと1ミリ秒超過、未確認世代を挟む区間、逆順、空台帳、指定範囲の外、重複項目や余分な項目の拒否も確認した。

以下の合成試験は台帳9件・照合6件が成功した。[引継ぎ例](../operations/recovery.md#照合結果と引継ぎ)の Core の3表の差、Analytics の集計進捗と品質の差、単独ファイルとして照合できない場合は、いずれも終了値1で表示内容が異なった。事故・停止・引継ぎの時刻は架空。今回はバックアップや復元の実行を含めていない。

```sh
node --test packages/core-db/test/backup-coverage.test.mjs
node --test --test-name-pattern='offline comparison is read only|standalone WAL-mode|permissions, dangling|an incident can affect tombstones|Analytics snapshots require|a second name for the same' packages/core-db/test/recovery.test.mjs
```

## 取得記録の先頭と復元実績の追試（2026-12-29）

全履歴の開始を12月17日00時 UTC とし、1〜11月に各1世代、12月7日・14日・23〜29日の10時に各1世代を置いた。20世代とも台帳の3項目は確認済み。標準入力から世代点検を実行すると、日・週・月の保持条件を満たして終了値0、検証済み世代間の超過は0件だった。一方、先頭から23日10時までは154時間あり、`review.initialInterval` に `elapsedMs: 554400000`、`overdueMs: 468000000` が出た。

検証済み世代が範囲内にないとき、最初の記録が未検証のとき、開始から24時間ちょうど・1ミリ秒超過を含め、世代と使用量と復旧の合成試験34件が成功した。Core 1万件と Analytics の隔離訓練も再実行し、移行版0016・0001、失敗工程なし、後片付け完了を確認した。

[復旧候補の記録](../operations/recovery.md#復旧候補を絞り込む) では、日次台帳の最終確認世代と、両DBが隔離先で一致した実績を別に確認した。片方の取得が初回異常と重なる世代は保全だけに留める。候補例は机上の合成記録で、本番に戻せる世代を自動判定する機能は設けていない。

## 主URLの欠落と両 DB の終了値（2026-12-29、基点 117608f2）

取得元の合成リンク1万件のうち1件だけ主URLを入れず、同じ状態を隔離先に複製した。整合性検査は `ok`、外部キー違反は0件。管理一覧と同じ主URL結合では9,999件しか見えず、従来の照合は終了値0だった。[主URLの部分一意索引](../../packages/core-db/migrations/0002_links.sql)は重複を防ぐが、予約がないリンクは残り得る。

Core の全業務行が一致した後に、隔離先でリンクごとに `is_primary=1` の行数を調べるようにした。停止中と削除済みも含む。上の例では `invalid primary URL reservations (affected links=1)` で終了値1となった。対象のID・URL・タイトルは出力しない。片側の予約だけが違う場合は従来の `mismatch in public_urls` を優先する。両側でリンク自体が欠けた場合や、予約内容の正しさは独立した証跡で確認する。

合成リンク1万件の Core と1日分の Analytics を SQLite CLI 3.54.0 で準備し、[照合のシェル例](../../packages/core-db/README.md)を `/bin/sh -eu`、Node.js 24.12.0（SQLite 3.50.4）で実行した。時間はプロセス起動を含む手元の各1回で、実環境の復旧所要時間を表さない。

| Core | Analytics | 表示 | 全体の終了値 | 経過時間 |
| --- | --- | --- | --- | --- |
| 正常 | 一致 | `Core=0 Analytics=0` | 0 | 0.20秒 |
| 正常 | 集計進捗に差 | `Core=0 Analytics=1` | 1 | 0.16秒 |
| 両側で主URLが1件欠落 | 一致 | `Core=1 Analytics=0` | 1 | 0.17秒 |
| 両側で主URLが1件欠落 | 集計進捗に差 | `Core=1 Analytics=1` | 1 | 0.15秒 |

照合前後で7ファイルとも内容は変わらなかった。Context7 は月間上限のため、固定版の Node.js 型定義と既存の移行 SQL を確認した。`pnpm --filter @shoug-link/core-db... typecheck`、同範囲のビルドと通常試験が成功した（Core 43件、管理契約10件）。別名だけが残る負例、削除済みの主URL予約を保持した正常例を含む。

## 未検証の範囲

この訓練は各 SQLite データベースを順番に取得する。実際の D1 で同じ時点を保証する仕組み、
SQL エクスポートからの行番号再現、独立した最新の予約・消費証跡、継続的な鍵保管と交代、
外部保管と通知、実際の障害時の RPO・RTO の確認は残る。
実運用の鍵、バックアップ形式、保存先、復元・再開の承認は別に必要となる。


### 運用点検票の閲覧（2026-12-30）

既存の `backupCoverage` と `checkD1Usage` の判定結果をローカルHTMLにまとめる `packages/core-db/scripts/operations-report.mjs` を追加。[運用手順](../operations/recovery.md#ブラウザーで運用点検票を読む)の合成例で、最新の検証済み世代と未確認の最新取得を区別し、24時間期限、日7・週4・月12の不足、過去の取得間隔、未確認工程を一覧化する。使用量は5項目の警戒と単位付き残量、異なる計測時刻・古い計測・欠測・同時刻総計の不整合・再計測の目安を表示。判定ロジックや現行のCLI出力は変更しない。

ローカルの合成データで追加試験5件、既存の台帳・使用量を含む29件に合格。Chromium・WebKitの各1試験（幅1280と幅320・文字125%）に合格し、外向き通信0、操作ボタンなし、横はみ出しなしを確認。入力外の値をエラーに出さず、不明時の判定は要確認のまま。実際の台帳・使用量・バックアップ取得・復元・通知・配備は未実施。
