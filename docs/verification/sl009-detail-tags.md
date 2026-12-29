# リンク詳細で必要なときだけタグを読み込む（#7、#9）

2026-12-29 にローカルで、フォルダ1件、タグ240件、リンク2件の合成データを使用した。先頭のリンクには1件目と240件目のタグを設定した。Chromium と WebKit の両方で 320 × 640 と 1440 × 900 の表示を確認した。

| 操作 | タグ一覧の追加取得 | 詳細内のタグのチェックボックス数 |
| --- | ---: | ---: |
| 変更前（`b06c87d`）に詳細を開く | 2回 | 240件（非表示） |
| 変更後に詳細を開き、フォルダを選ぶ | 0回 | 0件 |
| 「説明・タグ・公開期間」を初めて開く | 2回 | 240件 |
| 折りたたむ | 0回 | 0件 |
| 同じ詳細で再び開く | 0回 | 240件 |

初回は200件と40件の両ページを照合してから選択肢を表示する。折りたたんでも入力中の名前や分類を保持する。別の詳細には選択肢も取得中の処理も引き継がない。フォルダだけ変更して保存するときは `folderId` だけを送り、既存のタグは維持する。分類管理で候補が更新され、未保存の分類変更がある場合は、タグ欄が閉じていても変更を照合するために再取得する。

## 保護する操作

- タグ集合を返さない旧形式では分類を編集できない。取得中は変更した分類を送信せず、取得失敗時に再試行か分類変更の取り消しを選べる。取り消しても名前は残る。
- 元のタグも変更先も照合する。すべてのチェックを外した後に元のタグが候補から欠落した場合も、空集合で上書きしない。
- 改名後も同じ ID の選択を保持する。保存結果が不明なまま候補が削除されても、再試行する本文・冪等キー・版の条件は変えない。
- 320px 幅で、タグの2ページ目が届いたときと、期間エラーで折りたたんだ欄が再び開いたときに、編集中の日時欄の中央が画面内で操作できることを確認した。

## 再確認

依存パッケージをビルド後、`apps/admin-web` から次を実行する。専用試験は通信を合成応答に置き換え、実データを使わない。

```sh
node --test test/detail-tags.browser.mjs
SHOUG_WORKSPACE_BROWSER=webkit node --test test/detail-tags.browser.mjs
```

専用試験は各11件、既存の `workspace.browser.mjs` と `publication-edit.browser.mjs` は Chromium 62件、WebKit 61件。合成署名・ローカル SQLite による `worker.browser.mjs` と `webkit-origin.webkit.mjs` の統合試験2件、管理画面の型検査、ビルド、単体試験47件も通過した。ビルド時には従来のチャンクサイズ警告がある。実機、実環境の通信時間、料金への影響は未検証。API・権限・機能設定に変更はない。

事前確認では Context7 が月間上限に達していたため、[React のイベント](https://react.dev/reference/react-dom/components/common)、[Effect の後処理](https://react.dev/reference/react/useEffect)、[details の開閉](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/details)、[AbortSignal.any](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/any_static)、[MUI の Checkbox](https://mui.com/material-ui/react-checkbox/) を公式資料で確認した。
