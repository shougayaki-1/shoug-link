# SL-011 / SL-007 公開期間の入力と再開の確認

[画面設計](../design/05-ui-ux.md) の、入力エラーがある場所を開き、該当欄にフォーカスを置く方針に沿った変更。対象は管理画面の個別編集と一括再開・期限変更。

## 再現した操作と変更

- 終了日時の一部を消して「説明・タグ・公開期間」を閉じ、名前を直して保存すると、Chromium では保存処理より先に入力検証で止まり、画面からは原因が分からなかった。入力の途中では、値が空文字でも期限を解除しない。保存時に欄を開き、該当する入力欄にエラーを関連付けてフォーカスを移す。開始・終了が同時刻または逆順の場合も同様。明示的に空欄にした場合は従来どおり制限を解除できる。
- 開始前と期間終了のリンクを一括再開すると、従来は両方が「再開済み」になり、転送されると誤解しやすかった。個別編集では保存後の見込みと期間を表示し、変更を保存できたら照合済みの応答で再判定する。一括操作では各行と内訳を表示し、送信開始後の集計対象は応答を照合できた完了分に限る。期間外でも意図的に公開設定へ変更でき、期限変更・解除だけでは停止を解除しない。
- 期間は開始を含み、終了を含まない。日時は日本時間入力・UTC 保存。個別編集のミリ秒と一括指定の分単位を維持した。明示的な `null` は境界の指定なし。開始・終了のいずれかが未取得なら再開と期間変更を保留し、名前の変更や停止は可能。表示は端末時計と取得済みの公開設定に基づく。訪問時には利用上限やパスワードなどの条件も適用される。

## ローカル検証

Node.js 24.12.0、pnpm 10.34.10、Playwright 1.61.1。固定した依存関係をオフラインで導入し、管理・転送 Worker と管理画面のビルド、管理画面の型検査を実施した。Vite の既存のチャンクサイズと依存ライブラリの `use client` に関する警告は残っている。

| 対象 | 成功 | 内容 |
| --- | --- | --- |
| 管理画面の単体試験 | 43 / 43 | 期間境界のミリ秒、うるう日、値の省略と明示的な解除を含む |
| Chromium | 49 / 49 | `publication-edit`、`workspace`、`safe-area`、合成署名と一時 SQLite による `worker` |
| WebKit | 42 / 42 | `publication-edit`、`workspace` |

- 専用のブラウザー試験は隔離した幅 320 / 1440px のブラウザーと合成 API を使用した。端末のタイムゾーンをニューヨークに設定し、日本時間を UTC に変換する日付またぎ、日時欄とエラーの関連付け、修正後の Ctrl+Enter、固定の保存ボタンとの重なりを確認した。
- 320px の一括再開で、開始前・期間終了・期間内・期間未取得の 4 件中、対象は 3 件。2 件目で応答が不明になると、内訳は最初の完了 1 件だけになった。再試行で残り 2 件を処理し、期間未取得への書き込みは 0 件。確認画面を開いたまま時計を進めた場合、送信せずに開始前から期間内、期間終了へ切り替わった。
- 日付の一部を Backspace で消す操作は Chromium で個別・一括とも確認した。WebKit では期間の逆転と修正を確認した。実機の日時ピッカー、支援技術での読み上げ、実環境への接続と配備は未検証。

## 参照資料

作業前の Context7 は月間利用上限に達していたため、[React の入力イベント](https://react.dev/reference/react-dom/components/input) と [MUI の Text Field](https://mui.com/material-ui/react-text-field/) を確認した。日時入力と検証には MDN の [datetime-local](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/datetime-local)、[badInput](https://developer.mozilla.org/en-US/docs/Web/API/ValidityState/badInput)、[invalid](https://developer.mozilla.org/en-US/docs/Web/API/HTMLInputElement/invalid_event)、[details の open](https://developer.mozilla.org/en-US/docs/Web/API/HTMLDetailsElement/open) を参照した。
