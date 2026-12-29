# SL-012 — bounded current-page export (local candidate)

Partial #12: the already authorized admin list now offers CSV and JSON for the **currently displayed page only**, with an explicit count. No fetch, pagination crawl, upload, write, new API, persistent app cache, data migration, or deployment is performed by exporting. The result is an in-browser snapshot, not a fresh server authorization or a global backup. A new query, refresh/creation generation, page or list provider invalidates the prior snapshot immediately; a denied, failed, empty or loading list offers no export.

The file projects title, description, short URL, full destination URL, stored link status, favorite setting and configured UTC start/end. It does not export ETag, internal ID, cursor, audit or future arbitrary properties. The client already receives those user-facing values from the admitted list. The UI warns that the full destination may contain query or fragment information. CSV quotes every cell, escapes embedded quote/line-break boundaries, and prefixes spreadsheet-formula candidates (including leading whitespace, controls and full-width leaders); UTF-8 BOM supports Japanese text. JSON retains original text and distinguishes missing/null settings from explicit false where the list contract supports them. Neither file represents derived live redirect state, consumed limits, reservations, history or restoration evidence. CSV is a spreadsheet-oriented view; JSON is the lossless representation of this projection, not a complete import format.

## Evidence

- Locked offline dependencies; no new dependency or package-lock changes.
- Unit: admin-web 9/9 including 3 export tests (fixed projection, Japanese/quotes/multiline, formula candidates, exact JSON).
- Admin-contract build, admin-web typecheck and Vite build succeeded. Existing dependency directives/chunk-size warnings remain.
- Isolated synthetic Chromium fixture, widths 1280 and 320: actual CSV/JSON downloads; first/next page isolation; query pending, deny and empty-list export absence; no app storage or remote requests; 48px export button and no horizontal overflow. No real Access, D1, Safari/iPhone hardware, public deployment or production data used.

Remaining #12: selected/all results export with independent server scope and safe bounds, import preview/duplicates/commit/idempotency, CSV/JSON/text import and bulk edits with partial results/retry. Do not claim a full release or enable live publication.

## 選択範囲の追加（2026-12-26）

Dots 候補 755bcd6 を #43 の 50b996c に取り込み、ページ内の個別選択、全選択、解除を追加。選択中は表示した件数に限定して保存し、JSON の scope は selection。再検索・再読込・ページ変更で選択を破棄する。選択なしでは現在のページを保存する。分類情報と履歴は出力対象外。

pnpm check 95件、Chromium 25件成功。幅320・1280、合成認証とメモリーSQLiteで2件から1件を除外し、実際に保存したJSONの件数とURL、再検索時の解除を照合。合成一覧でCSV・JSONのページ分離、検索中・権限拒否・空一覧で保存不可を確認した。全検索結果の出力、登録・編集・再開、実機・実環境は未検証。

## ページ内の一括停止

選択した公開設定のリンクに限り、確認画面で対象URLと件数を表示。WebセッションのCSRF検証、If-Match、対象ごとの冪等キーを使って順次PATCHする。競合は上書きせず、結果不明または認証失敗で後続を中断する。ダイアログ内で同じキーを再利用し、確認済みの操作は再送しない。閉じた後の永続的な再開とジョブAPIは未実装。

幅320・1280のChromiumで2件を選択。合成署名とSQLiteで一方は並行編集、もう一方は保存直後に503を返した。再試行で停止1件・競合1件を表示し、停止済みの版が増えず、競合行が公開設定を維持することを確認。回帰95件、ブラウザー25件成功。

## 検索条件に合う全ページの保存（2026-12-29）

1. 一覧で条件と並び順を決め、「エクスポート」を開く。既定は現在のページで、選択中はその行だけが対象になる。
2. 複数ページあり、行を選択していない場合に「全ページを取得」を選べる。どのページから操作しても先頭から同じ条件で読み直す。進捗を見ながら中止できる。
3. 完了後に対象の範囲と件数を確認し、CSV または JSON を保存する。ファイル名は `shoug-link-matching` で始まり、JSON の `scope` は `matching`。保存する列はページ単位と同じ。CSV は数式候補のセル先頭にアポストロフィを付け、JSON は入力どおりの値を保つ。

**転送先のクエリ、フラグメントや説明も含む。** 保存先と共有範囲を確認する。サーバーが一時点の状態を固定する機能はなく、取得中の追加・削除・並べ替えにより件数や内容が変わることがある。復旧には使えない。

既存の一覧 API を1回200件、最大50ページ（10,000件）まで利用する。端末で保持する出力用データも、各ページを整形前の JSON に変換した合計で16 MiBまでに制限した。最終ファイルは空白や引用符などによりサイズが異なる。上限を超える場合は条件を分けて取得する。ID・短縮 URL の重複、版の不整合、カーソルの繰り返し、途中失敗や中止では途中までの結果を保存できない。権限が失われた場合はパネルを閉じ、一覧を読み直す。

合成データによる `test/scan-pages.test.mjs` で上限と中止、途中失敗、条件の維持を検証した。`test/import-export.browser.mjs` では Chromium と WebKit の幅320・1280で、2ページ目から202件を取得し、利用者の保存操作後に CSV と JSON の実ファイルを検査した。1件選択時の範囲、途中中止、503 と403、端末ストレージに保存しないことも確認した。実データ・実機は使っていない。

Context7 は月間上限に達していたため、MDN の [AbortSignal](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal) と [URL.revokeObjectURL](https://developer.mozilla.org/en-US/docs/Web/API/URL/revokeObjectURL_static) を参照した。
