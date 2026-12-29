# #26 ブラウザ拡張と Raycast の検証

基点は #59 の 5c1c2f0。Node 24.12.0、pnpm 10.34.10、macOS。配布、ストア申請、実際の認可、外部設定の変更は行っていない。

## 操作の範囲

- Chrome と Edge 向けの [WXT](https://wxt.dev/guide/essentials/entrypoints.html) / Manifest V3。拡張ボタンで現在のページ、右クリックメニューで選択リンクまたは選択文字列を取得する。手入力も可能。作成後や検索結果から短縮URLをコピーまたは QR 表示できる。検索欄が空なら最近の有効リンクを 10 件ずつ表示する。「お気に入りのみ」を選んで検索すると絞り込める。クリップボードの読み取り、コンテンツスクリプト、閲覧履歴の取得は使わない。
- Raycast は macOS 向け。Create Short Link、Shorten Clipboard URL、Search Links、Favorite Links、Open Dashboard、Sign Out の6コマンド。クリップボードの読み取りは専用コマンドだけ。検索は入力を300ミリ秒待ってから問い合わせる。個別のアクセス分析は管理 SDK に未実装で、Raycast から利用できない。
- どちらも作成時に URL と任意の名前・スラッグを確認できる。既存の管理 SDK による作成と検索だけを使用し、検索結果は短縮URL、タイトル、リンクID、転送先ホスト名に限定する。作成結果が不明なときは、同じフォームを開いたまま「最近のリンク」を確認する。再試行は初回送信から23時間未満で同じ入力に限る。フォームを閉じると未確定のキーも消えるので、再作成前に一覧を確認する。

## 設定と承認境界

標準ビルドには認可設定がない。ブラウザは [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) と contextMenus のみでホスト権限なし。Raycast も認証やダッシュボードを起動しない。#2 の専用クライアント検証が通るまで実接続しない。

承認された非公開ビルドだけで、ブラウザ用の `SHOUG_LINK_BROWSER_PUBLIC_METADATA` または Raycast 用の `SHOUG_LINK_RAYCAST_PUBLIC_METADATA` に公開クライアントの JSON メタデータを渡す設計。値はビルド成果物に含まれる。client secret、固定キー、トークンは渡さない。issuer、clientId、resource、redirectUri、authorizationEndpoint、tokenEndpoint、任意の revocationEndpoint のみを受け付ける。接続先は Staging 管理 API と同一チームの Access 発行元に限定する。認可とコード交換の両方に [resource](https://www.rfc-editor.org/rfc/rfc8707) を付け、[Access の S256 制約](https://developers.cloudflare.com/cloudflare-one/access-controls/authenticate-agents/) に合わない challenge はペアごと生成し直す。

- ブラウザの設定ありビルドでは issuer と管理 API の2ホスト、identity と storage を追加する。[identity.getRedirectURL](https://developer.chrome.com/docs/extensions/reference/api/identity) の oauth パスと完全一致しなければ接続しない。認証はサービスワーカーが担当し、拡張自身の popup.html からだけ処理を受ける。トークンは [storage.session](https://developer.chrome.com/docs/extensions/reference/api/storage) に限定し、再起動後は再接続が必要。選択URLは対象タブで一度だけ利用でき、有効時間は60秒。Edge で返る実際の redirect と登録互換性は未確認。
- [Raycast の PKCEClient](https://developers.raycast.com/api-reference/oauth) で AppURI の厳密な一致と S256 を確認し、state 照合とトークンの保管をホストに委ねる。Web 中継や OAuth 代理は使わない。複数コマンドからの資格情報更新は [supportPath](https://developers.raycast.com/api-reference/environment) の空の session.lock で排他する。強制終了後に残った場合、他のコマンドが停止したことを確認してから空のロックだけを削除する。設定画面からの直接ログアウトはコマンド側のロック外であるため、更新結果の保存直前にも旧資格情報の一致を再確認する。
- ロールバックはこの2クライアントを停止し、接続済みなら Sign Out またはログアウトでローカル資格情報を破棄する。サーバー失効が未確認の場合は別途確認が必要。Worker の設定や DB migration に変更はない。

## 2026-12-29 の追試

基点は #83 の fdfae2f。Node 24.12.0、pnpm 10.34.10、macOS で実施。Context7 は月間上限で参照できず、下記の公式資料と固定依存の型定義を確認した。

- 右クリック時の [pageUrl](https://developer.chrome.com/docs/extensions/reference/api/contextMenus) とタブ ID を、ポップアップを開く時点のページと照合する。同一オリジンの遷移後も [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) 権限が残る場合があるため、URL が変われば古い選択を破棄し、現在のページまたは手入力に戻す。履歴は取得せず、同じ URL への再読み込みまでは区別しない。
- URL・名前・スラッグは上限を超えても切り詰めて送らない。作成応答は転送先・スラッグ・初期状態・版・分類を確認し、作成と一覧の ETag は ID と版に照合する。不一致や通信途絶では作成成功を表示しない。初回と同じ入力に戻すと、スラッグの大小文字・既定ポート・前後の空白の違いがあっても最初の本文とキーを使う。Core の24時間の保持期限に Web と同じ1時間の余裕を取り、時計が戻って初回より前になった場合も再送しない。
- Raycast では [入力値の自動保存](https://developers.raycast.com/api-reference/user-interface/form) を無効にし、未確認時は [Action.Push](https://developers.raycast.com/api-reference/user-interface/actions) で最近のリンクを確認できる。両画面とも、検索失敗時はそのページを再試行でき、[結果が空でも](https://developers.raycast.com/api-reference/user-interface/list)前のページに戻れる。

再現手順は次のとおり。最後の試験には [Playwright Chromium](https://playwright.dev/docs/chrome-extensions) の導入が必要。

```sh
corepack pnpm install --frozen-lockfile --ignore-scripts --prefer-offline
corepack pnpm --filter @shoug-link/browser-extension... --filter shoug-link-raycast... run build
corepack pnpm --filter @shoug-link/browser-extension --filter shoug-link-raycast --filter @shoug-link/quick-links run typecheck
corepack pnpm --filter @shoug-link/browser-extension --filter shoug-link-raycast --filter @shoug-link/quick-links run test
corepack pnpm --filter @shoug-link/browser-extension run build:edge
corepack pnpm --filter @shoug-link/browser-extension run test:browser
```

型検査、Chrome・Edge・Raycast ビルド、通常17件（共通12、拡張3、Raycast 2）と Chromium 149.0.7827.55 の MV3 結合試験1件が成功した。

- 一時プロフィールで実際のポップアップとサービスワーカーを起動し、タブ・メニュー・認可・通信・クリップボードは合成処理に置き換えた。同一タブの遷移、過長入力、二重送信抑止、応答不一致と通信途絶を挟む同じキーでの再試行、コピー拒否時の手動選択、QR の独立復号、お気に入り検索と前後移動、空・失敗・再試行、ログアウト時の入力消去を確認した。
- 380×590 と 320×550 の表示を確認し、暗色・明色と文字サイズ125%でも確認した。拡張ページの既定スタイルで入力文字が10.5pxに縮む現象を14pxに修正。幅320pxで QR を開いてからコピーすると通知で下端が約34px隠れたため、[描画前に表示位置を調整](https://react.dev/reference/react/useLayoutEffect)し、QR 全体が収まることを試験に追加した。
- 別途一時的な [Vite](https://vite.dev/guide/api-javascript.html) の合成ホストで Raycast の React 画面を起動し、専用コマンドだけの読み取り、作成・再試行・コピー、ページ失敗と復帰、[古い検索応答の破棄](https://react.dev/reference/react/useEffect)を確認した。これは単発の操作確認で、上記の試験数に含めない。

Chrome・Edge の実際のツールバー、右クリックや選択操作、Raycast 本体のアクション順・戻る操作、OS クリップボード、実認可・実 API は未検証。下記の受入条件は継続し、権限・認可設定・配布状態に変更はない。

## 2026-12-26 の確認

1. `pnpm install --frozen-lockfile --ignore-scripts`、`pnpm check` で型検査、全ビルド、131件成功。新規の共通8件、拡張2件、Raycast 2件を含む。Raycast は ray build の成果物と合成ホスト上の認証開始、コールバック不一致、PKCE、ストア更新、排他、失効を確認。独立レビューの指摘に基づき遅延した更新でログアウトが取り消されないことと、結果不明の作成キーの再利用を検査。
2. `pnpm --filter @shoug-link/browser-extension run build:edge` 成功。Chrome ビルドは通常の pnpm check に含む。
3. `pnpm --filter @shoug-link/browser-extension run test:browser` はインストール済みの Playwright Chromium を使用。既定版を一時プロフィールに読み込んで接続不能を確認後、一時コピーで合成 metadata をビルドし、タブ・右クリックイベント・認可画面・通信・クリップボードだけをテスト側で置き換えた。拡張ページとサービスワーカーのメッセージ、URL 確認、作成、入力拒否、コピー、QR の独立復号、検索、空・失敗時の表示、ログアウト後の session/local 空状態を検査。幅380pxと320pxを確認し、コピー通知が QR を覆った初期不具合を直して画面内表示の検査を追加。合成ホストは配布コードに含めない。

実際の Chrome/Edge のツールバーやメニュー操作、OS クリップボード、Raycast 本体、実 Access・実 API、ストア上の ID、失効・更新の実機動作は未検証。特に既存の管理 API は異なる Origin と cross-site を拒否するため、拡張の実際のリクエストが拒否される可能性がある。認可設定、Origin 検査、機能フラグは変更していない。これらの確認まで #26 の受入は継続。

## Managed OAuth 形式の追試（#2・#22・#26）

[Cloudflare の公式例](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/#token-format)
にある小文字の oauth: を不透明なアクセス資格の一部として扱う。
CLI、ブラウザ・Raycast 共通クライアント、SDK、Admin は同じ形式検証を使用する。
トークン全体は 8192 文字以内の ASCII に制限し、空の本体・追加のコロン・改行・上限超過を拒否する。
署名済み Access JWT の検証は引き続き必須。

固定 lockfile から対象をビルドした後、以下の 18 件が成功した。
ループバック、更新と再送、失効要求をすべて合成データで確認。実際の Access は未検証。

```sh
node --test apps/admin-worker/test/oauth.test.mjs apps/cli/test/oauth.test.mjs clients/quick-links/test/workflow.test.mjs
```
