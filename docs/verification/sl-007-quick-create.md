# SL-007 クイック作成 UI

この段階では「リンク先を貼り付ける → 短縮する → 結果をコピーする」の
3操作を実装する。React / Vite / MUI の UI は `apps/admin-web`。
入力は HTTP(S) のリンク先だけ。結果はコピー・選択できるテキストで表示し、
自動遷移やリンク先へのアクセスはしない。権限・入力・通信エラーを区別し、
生の応答本文や認証情報は表示しない。コピーできないときは選択して手動コピーへ案内する。

## 実APIとの境界

`CreateLink` はフロントエンド内部の依存境界で、HTTP スキーマではない。
現在の本番ビルドに接続先・合成アダプターは含めない。#6 の既存 Problem Details
デコーダー、認可、D1、Worker、既存 CI は変更しない。#6 の認証済み同一オリジン
接続ができるまでは、管理画面に未接続を明示して発行操作を無効にする。

同一画面上で結果不明の操作を明示的に再試行するときは初回から23時間未満に限り、同じ冪等性キーを使う。
別のURLを処理したり、再試行だけが認証等で拒否されたりしても未確定のキーは失わない。
保持は同一画面のメモリ内20件までで、入力・キー・結果をブラウザストレージに
保存しない。実アダプターは認証・principal の範囲を固定し、同じキーを別 principal に
送らないこと。リロードやログアウトをまたぐ結果照会は未実装。再作成前にリンク一覧で登録状況を確認する。

## 応答を受け取れなかった場合の再送期限

統合 PR #76 のレビュー後、ローカル HTTPS、合成署名と SQLite で、保存直後の応答を失い、24時間の受付記録が失効した後に同じキーで別の短縮URLを発行できることを再現した。初回の送信時刻を保持し、一括登録と共通の判定で、23時間以降または時計が初回より前に戻ったときは CSRF 取得前に停止する。残り1時間は通信の遅延や時刻差のための余裕。時刻やパスワードを再送用の入力に含めない。

幅320・1280の Chromium でパスワード付き1回限定リンクの応答を失わせ、合成の受付記録を失効させた。24時間を超えた再試行でリンクは1件に留まり、一覧から検索できた。23時間直前の認証拒否で期限が延びず、別のURLを入力して戻っても再送できないことも確認した。期限切れの操作は画面を開いている間、未確認20件の上限に含め、古い操作を自動で破棄しない。

## 合成検証

Mac の Node 24.12.0、pnpm 10.34.10 で `pnpm check` 合格（純テスト6件：
UI 4、リポジトリ2）。製品ビルドの MUI の `use client` に関する警告は
クライアント単独バンドルでの非致命的な警告で、設定で隠していない。

`pnpm --filter @shoug-link/admin-web test:browser` は、
ビルド後にループバック専用 Vite と既存 Playwright Chromium を使用する。
PC 1280px・iPhone タッチプロファイル・320px ダークで、正規フォームから
作成ボタン／Enter、結果フォーカス、コピーと手動代替、長すぎるURLの非切詰め、
二重送信拒否、権限拒否、同一キー再試行、結果不明のキー維持を確認した。
試験10ケースすべて合格（親テストを含むランナー集計11件）。
外部リクエストを遮断し、コピーは試験用メモリだけに記録した。製品 bundle と
preview には合成結果がなく、未接続のまま作成不可であることも実ブラウザで確認した。

これは物理 iPhone/Safari、端末クリップボード、実際の発行や Access ログインの
検証ではない。#7 の管理一覧・編集／停止／復元、PWA実機検証、認証済み実経路は後続。
デプロイしていない。

参考：[React createRoot](https://react.dev/reference/react-dom/client/createRoot)、
[Vite ガイド](https://vite.dev/guide/)、
[MUI ダークモード](https://mui.com/material-ui/customization/dark-mode/)。

## ホーム画面追加の基盤と切断時の動作（2026-12-26）

管理専用 origin のルートを起動先・識別子に固定し、現在のクエリやリンクIDは
起動先に引き継がない。Access 配下を想定し、同一 origin の manifest に
`crossorigin="use-credentials"` を指定。192/512px PNG と Apple 用 180px PNG は
同梱の link.svg から生成した。ブラウザ標準のホーム画面追加を使う。

静的ファイルの再利用はブラウザの通常の HTTP キャッシュに任せる。
Service Worker、Cache Storage、バックグラウンド同期は使わない。
認証後の HTML や API をオフラインで再生しないため、オフライン起動は対象外。
配信時に HTML・API・認証応答の no-store、Access 経由の manifest とアイコン、
iPhone のホーム画面からの起動・再認証を別途確認する。

Node 24.12.0 / pnpm 10.34.10 で上述の check と test:browser を再実行。
単体6件、Chromium 11ケース（親含む12件）合格。iPhone 13 相当で切断中の
フォーム送信拒否、再接続時の入力維持と自動送信なし、明示的な作成を確認。
ブラウザの接続状態はヒントなので、オンライン時の通信失敗処理も維持する。
製品 preview では manifest・アイコン実寸・Service Worker 登録なし・
Cache Storage が空であることを検査。実機インストールや HTTP 配信設定は未検証。

参考：[MDN インストール要件](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)、
[manifest](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest)、
[React useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore)。

## 外観の設定

初期値は端末設定。ヘッダーの「外観」からライト／ダークを選べる。
[MUI のテーマ切替](https://mui.com/material-ui/customization/css-theme-variables/configuration/)
を利用し、明示選択したときに `shoug-link-theme` だけを localStorage に保存。
切替追加後、pnpm check と Chromium 12ケース（親含む13件）合格。
幅320pxで OS 設定の切替、手動上書きと再読込、端末連動への復帰を
背景色の実測で確認。入力は切替時も維持され、ストレージには残らない。

## 内部APIアダプター（#6・#7）

bddd23f 起点。pnpm check 72件、Chromium 13ケース成功。モバイル相当の合成HTTP応答で作成後401から手動再試行し、CSRF再取得と作成キー維持を確認。別途Honoと合成署名・SQLiteで不正Origin、重複Cookie、別セッション、異なるaudience、権限失効の拒否と冪等再送を検証。既定ビルドは送信無効を確認。実Access、配信、実機、ブラウザーから実D1までの通し試験は未実施。
