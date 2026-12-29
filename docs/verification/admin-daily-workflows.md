# 管理画面の日常操作

[#7](https://github.com/shougayaki-1/shoug-link/issues/7) と [管理画面の再設計](admin-web-82.md) の続き。2026-12-29、基点 fdfae2f。既存画面での操作を短くし、編集中や応答が届かない場合の挙動を確かめる。

## キーボードと操作メニュー

一覧で ⌘K / Ctrl+K を押す。広い画面はヘッダーの「操作」、すべての幅で「設定」から「操作メニュー・キー設定」でも開ける。操作名の絞り込みはブラウザー内で完結し、文字を入力して Enter で先頭を実行、上下キーで候補を移動、Esc で閉じる。作成とインポートは前回の結果確認が必要な間は出さない。アクセス分析も既存の利用条件に従う。

| キー | 操作 |
| --- | --- |
| / | 一覧の検索欄で現在の検索語を選択 |
| N | URL の入力欄へ移動。作成の実行は別操作 |
| G、続けて L | すべてのリンクに戻る |
| G、続けて A | 利用可能な場合にアクセス分析を開く |
| ⌘Enter / Ctrl+Enter | 詳細の入力欄で編集を保存。未確認の再試行には画面内のボタンを使う |

日本語の変換中、入力欄、ダイアログ内では一覧のキー操作を受け付けない。操作メニューの「文字キーを使う」を外すと、修飾キーなしの操作を無効にできる。設定変更時にブラウザーに残すのはオン・オフだけ。保存できない場合は初期値をオフにして、そのタブ内で切り替える。

[W3C の文字キーの要件](https://www.w3.org/WAI/WCAG22/Understanding/character-key-shortcuts.html)と[モーダルのフォーカス管理](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)を確認し、既存の [MUI Dialog](https://mui.com/material-ui/react-dialog/) とフォームの送信処理を共用した。[React の状態保持](https://react.dev/learn/preserving-and-resetting-state)に合わせ、操作メニューの開閉で作成・編集フォームを作り直さない。

## 確認条件

Node.js 24.12.0、pnpm 10.34.10。テスト用ブラウザーで通信先をローカルに限定し、クリップボードと一覧応答は合成データを使う。Chromium と WebKit でそれぞれ次の一覧試験 17 件が成功した。検索語の選択、IME、設定の再読込、メニューから別画面へ移る際の未保存確認、保存応答を保留した間の二重送信防止を含む。

```sh
pnpm --filter @shoug-link/admin-web exec node --test test/workspace.browser.mjs
SHOUG_WORKSPACE_BROWSER=webkit pnpm --filter @shoug-link/admin-web exec node --test test/workspace.browser.mjs
```

Chromium の 1440×900、1100×740、768×1024、390×844、320×640 で一覧・操作メニュー・詳細の横あふれがないことを確認。実機の日本語入力、読み上げ、OS やブラウザーが優先するキーバインド、実環境での利用は未検証。
