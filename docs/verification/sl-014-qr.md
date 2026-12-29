# SL-014 短縮URLの QR 生成と読取検査（2026-12-26）

クイック作成の成功後と、ゴミ箱を除く一覧で使用できる。符号化するのは検証済み HTTPS 短縮URL。転送先、ページの検索内容、認証情報は画像に含めない。配信状況やリンク先への到達は検査しない。通常URLを使った配布では QR 経由の集計はできない。

- 256 / 512 / 1024 / 2048 px、色4種、背景3種、訂正 L / M / Q / H、余白4 / 6 / 8 / 12セル。標準・印刷・カードの組み込み設定。[DENSO WAVEの余白要件](https://www.qrcode.com/en/howto/code.html)を維持する。
- ロゴ選択時は H に固定。1 MiB、各辺2048 px以内の PNG のみ。ヘッダー検査後、ローカルの描画結果を192 pxのPNGへ再符号化し、当該データだけを埋め込む。元ファイル、名前、画像メタデータを転送・保存しない。外部画像参照を受け付けない。
- SVG は整数ピクセルのセルを中央配置。ブラウザーで SVG を描画して PNG を作り、描画内容をデコードして短縮URLと一致した場合だけ保存可能にする。メモリ負荷軽減のため、768 pxを超える画像の画面内検査は768 pxで実施。実機での読取を保証しない。
- [uqr 0.1.3](https://github.com/unjs/uqr/tree/v0.1.3) と [jsQR 1.4.0](https://github.com/cozmo/jsQR) を使用。既存のテスト用デコーダーを動的に読み込む。配布物に uqr-LICENSE.txt と jsqr-LICENSE.txt を同梱。

## ローカル検証

基点 66be646。Node 24.12.0、pnpm 10.34.10。pnpm check 108件、pnpm --filter @shoug-link/admin-web test:browser 28件（親含む）。古い共通契約の生成物がある場合は先にワークスペース全体をビルドする。

Chromium で幅1280・320の作成結果から512・256 pxの通常画像を出力し、一覧からは1024・256 pxの装飾画像を出力。PNG と SVG の計8ファイルを実寸で読み戻し、全て短縮URLと一致。装飾時は背景色、サイズ、ロゴ解除後の訂正レベル復帰、偽装PNG拒否、横溢れも確認。合成データだけを使い外部リクエストを遮断。

この時点での残作業はユーザー定義プリセットの保存、任意のURLラベル、専用エイリアス（#16）と集計。

## 別名の選択とスタイルの再利用（2026-12-29）

### 配布するとき

1. リンクの詳細から「その他の操作」→「別名URL」を開く。QR 経由の利用を区別する場合は専用の別名を登録し、ほかの媒体で同じ別名を配布しない。
2. 「登録済みの別名」のうち配布する行で「QRコード」を押す。**表示されたドメインと短縮名の両方を確認する。** 同じ短縮名でもドメインが違えば別の URL になる。入力中の短縮名や主 URL を代わりに使うことはない。
3. 読み取りの一致を確認して PNG または SVG で保存する。「別名一覧に戻る」か Escape で元の行に戻る。登録前の入力も維持する。

[別名管理](sl016-web-aliases.md) と同じ確認済みドメイン・登録済み別名を使う。リンクの公開期間内で有効な別名だけを対象とし、プレビュー前と画像保存時に同一オリジンの管理 API から再取得する。主リンクの版・ETag、別名の ID・ドメイン・短縮名・URL が一致し、予約が一意であることを確認する。利用上限機能が有効な場合は共有の使用済み回数もその都度確認する。確認中に画像を変更するか画面を閉じると、その保存は取り消す。

通常の QR 作成にはこの照会を追加していない。どちらも転送要求を行わず、使用回数を消費しない。公開期間は端末時刻で判定する。直近の確認後の変更、実際の転送可否、紙面での読み取りは保証できない。

### 同じ見た目を別のリンクに使うとき

1. 画像の設定後に「この端末のスタイル」→「スタイルを保存」を選ぶ。ロゴ使用中は表示どおり誤り訂正 H を保存する。
2. 次の QR 画面で「マイスタイル」を選択する。通常は標準設定で開き、ロゴは新しい画像に引き継がない。
3. 更新は「スタイルを上書き」、消去は「保存を削除」。スタイルを削除しても作業中の画像とダウンロード済みの画像は変わらない。

[UI 設計](../design/05-ui-ux.md) の永続化範囲に、明示保存時だけ同じブラウザー・オリジンで共有する表示設定を1件追加した。[Web Storage](https://html.spec.whatwg.org/multipage/webstorage.html) の専用キーには色・背景・サイズ・余白・誤り訂正の固定候補だけを書き込む。URL、個人名、ファイル名、ロゴ、自由入力は含めない。未対応の値や余分な項目は適用しない。保存できない環境でも画像の作成は継続できる。クラウドへの同期は行わない。

### 確認した範囲

基点 `fdfae2f`、Node.js 24.12.0、pnpm 10.34.10、Playwright 1.61.1。ローカル限定の合成画面で外部要求を遮断した。Context7 が月間上限に達していたため、[React の状態管理](https://react.dev/learn/preserving-and-resetting-state)、[副作用の後始末](https://react.dev/reference/react/useEffect)、[MUI のモーダル](https://mui.com/material-ui/react-modal/)、[Playwright のダウンロード](https://playwright.dev/docs/downloads)と[時刻制御](https://playwright.dev/docs/clock)を参照した。

- 管理画面の型検査・ビルド、通常試験26件、Chromium の関連試験50件（親テストを含む）、WebKit の専用試験5件が通過した。
- Chromium と WebKit、幅1280と320でロゴ付き別名の PNG・SVG 各1件、スタイル再適用後の主 URL の PNG 1件を保存した。合計12ファイルを実寸256 pxで再描画し、全件をデコードして選択した URL と一致した。ロゴと下書きが別の画像に混入せず、保存した5項目だけが再読込後に残り、削除後の保存件数は0だった。
- 幅320で保存操作が画面外にあったためプレビュー直下へ移し、幅320・1280、高さ800で両ボタンの全体と高さ48 px以上、横はみ出しがないことを確認した。WebKit で上限到達の警告を出した直後に Escape が効かないケースを観測し、ボタンが消えた時点で警告へフォーカスを移した。修正後、対象試験を追加で3回連続実行して成功した。
- 重複した別名、ドメイン利用不可、保存直前の上限到達、公開開始・終了、確認中の色変更、端末保存拒否を確認した。合成の署名と SQLite を使う統合試験では別名追加直後の QR 表示、停止・版競合時の無効化、元の行への復帰を確認した。

```sh
corepack pnpm --filter '@shoug-link/admin-worker...' --filter '@shoug-link/redirect-worker...' run build
corepack pnpm --filter '@shoug-link/admin-web' run typecheck
corepack pnpm --filter '@shoug-link/admin-web' run build
corepack pnpm --filter '@shoug-link/admin-web' run test
cd apps/admin-web
node --test --test-concurrency=2 test/qr-alias.browser.mjs test/quick-create.browser.mjs test/worker.browser.mjs test/workspace.browser.mjs test/safe-area.browser.mjs
SHOUG_WORKSPACE_BROWSER=webkit node --test test/qr-alias.browser.mjs
```

実機カメラ、印刷物、実 Safari、実 Access・D1、配布後の実集計は未検証。任意の URL ラベルとサーバー側のプリセット管理は未実装。

### 独立レビュー後の再確認

公開期間の項目を取得できない場合は、明示的な期限なし（`null`）と区別して別名の QR 操作を止める。保存前の再照会で権限が失われたり、登録情報が一致しなくなった場合も、戻った画面に古い別名の操作を残さず、一覧の再取得を案内する。同じマイスタイルを上書きしたときも選択表示が残ることを確認した。専用の合成試験は Chromium と WebKit で各8件、署名付きの Chromium 統合試験は1件成功。
