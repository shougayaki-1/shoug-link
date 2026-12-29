# 手元の短縮URLからリンクを探す

[#7 管理画面](https://github.com/shougayaki-1/shoug-link/issues/7) と [#9 一覧検索](sl009-classification.md) の追加確認。2026-12-29、基点 `74c2ec1`。

1. 一覧上部の「リンクを検索」に、主リンクの短縮URLを `https://` から貼り付ける。**秘密を含む文字列は入力しない。** 通常検索は入力後に同一オリジンの管理 API へ検索語を送る。短縮URLを探すときは、貼り付ける前に `?` や `#` 以降を除く。
2. 「短縮URLで探す」を押す。ドメインと短縮名が両方一致する主リンクだけが表示される。別名は対象外。「続きを探す」が出たら、未確認の候補が残っている。目的の行から詳細を開ける。
3. 見つからなければ、状態・お気に入り・フォルダ・タグの条件を確認する。「ごみ箱で探す」は検索語と分類を保ち、状態をごみ箱に切り替える。「通常検索に戻る」でタイトルや転送先などの検索に戻る。

通常検索の上限は256文字。257〜326文字の正規の主URLは直接、完全一致で探す。認証情報、クエリ、フラグメント、余分なパスがある文字列から短縮名を推測しない。入力した URL と候補のページ位置は画面のアドレスや履歴に追加せず、端末にも保存しない。再読み込み後は貼り付け直す。

## 検索と確認の範囲

既存の一覧 API は短縮名を部分一致で検索し、主URLを返す。URL全文の指定では短縮名を照合しない。完全一致を選ぶと、短縮名を検索語にして1回の操作で最大2ページ、各200件を照会する。主URLが一致した行だけを一覧に渡す。候補のページ位置は通常のページ送りと分離し、途中の候補を一括操作やエクスポートに渡さない。別名の逆引きや転送先へのアクセスは行わない。照合中に登録内容や並び順が変わると候補が移動し得る。

12月29日の追試では、転送時と同じく `HTTPS://Short.Test/ReF-2` でも `https://short.test/ref-2` を探せるようにした。完全一致に使う入力の英大文字だけを小文字にし、通常検索と検索欄には原文を残す。API応答は従来どおり正規の表記だけを受け付ける。文字変換で別のURLと誤認しないよう、[英字に変換され得る記号](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RegExp/ignoreCase#description) やパーセント符号化は完全一致の対象外。幅320px、1280pxの Chromium・WebKit で同じ短縮名を持つ別ドメインを見分け、通常検索へ戻ったときに原文で再検索した。最長326文字でも確認した。

Context7 は月間上限に達していたため、[WHATWG URL の直列化](https://url.spec.whatwg.org/#concept-url-serializer)、[DOM の中止通知](https://dom.spec.whatwg.org/#interface-abortsignal)、[React の副作用の終了処理](https://react.dev/reference/react/useEffect#fetching-data-with-effects)を確認した。

## 合成データでの結果

- 続きを検索する操作をまたいで、既に使ったカーソルに戻る応答を拒否する。途中で失敗したときは直前に成功した位置から再試行できる。フォルダや複数タグの絞り込みと異なる行は通常の一覧でも表示しない。追加確認で関連単体試験6件、Chromium の検索・管理画面試験27件が成功した。

- 専用試験はローカルの管理画面で一覧要求を受け、既存の合成署名・メモリー SQLite の一覧ハンドラーで処理した。外部通信と書き込みを遮断し、コピー先はテスト内の変数に限定した。
- 10,002件のうち `https://short.test/ref-2` は通常検索で0件。完全一致へ切り替え、400件・800件の確認後に6ページ目で1件だけ表示された。先頭の別ドメイン `other-short.test` の同じ短縮名とは区別できた。コピー・詳細表示・ごみ箱への切り替えを Chromium と WebKit の幅320・1280で確認した。
- 最長326文字の主URLは短縮名64文字で照会できた。長すぎる入力、通常の転送先、クエリとフラグメントを含む合成URL、日本語の検索を確認した。途中で429を返すと失敗した位置から再試行し、検索語変更後に古いエラーを表示しなかった。
- Node.js 24.12.0、pnpm 10.34.10。管理画面の型検査・ビルド、通常試験29件、Chromium 関連試験61件（親テストを含む）、WebKit 関連試験27件が成功した。実データ、実端末、実 Access・D1、リモートの消費量や応答時間は未検証。

```sh
corepack pnpm --filter '@shoug-link/admin-worker...' --filter '@shoug-link/redirect-worker...' run build
corepack pnpm --filter '@shoug-link/admin-web' run typecheck
corepack pnpm --filter '@shoug-link/admin-web' run build
corepack pnpm --filter '@shoug-link/admin-web' run test
cd apps/admin-web
node --test --test-concurrency=2 test/primary-search.browser.mjs test/quick-create.browser.mjs test/workspace.browser.mjs test/safe-area.browser.mjs test/page-export.browser.mjs test/worker.browser.mjs
SHOUG_WORKSPACE_BROWSER=webkit node --test --test-concurrency=2 test/primary-search.browser.mjs test/workspace.browser.mjs
```

## 応答を受け取れないときの再確認

主URLの検索で400件を見た後、次の200件で「一致なし」になったケースを確認した。同じ短縮名を指定して新規作成し、保存後に応答を受け取れないと、新しいリンクは先頭側の候補に入ることがある。従来の画面では検索結果を更新せず、最後の候補からだけ読み直してもその新規リンクを見落とした。

結果不明の後で、一致した主URLがなければ先頭の候補から再確認する。すでに一致した主URLと通常の一覧では、表示しているページを再取得する。どちらも入力中の再試行キーを維持し、一覧の一致だけでは作成成功と判定しない。幅320と1280の合成試験で読み込み位置が先頭、200件目の後、400件目の後、先頭となり、追加された1件だけが表示された。同じ操作を Chromium と WebKit で確認した。

署名付きのローカル試験でも、幅320で保存後に作成応答だけを空にした。再試行前に保存済みの短縮 URL が一覧に現れ、同じ要求の再試行後もリンク、URL 予約、変更履歴、イベント、冪等キーは各1件だった。最初に一覧を取得した後、各試行とも CSRF の取得、作成、一覧の再取得の順に1回ずつだった。幅の広い画面では初回にフォルダも取得する。通常341件、Chromium 134件、WebKit 96件が成功した。
