# #26 ブラウザ拡張と Raycast の検証

基点は #59 の 5c1c2f0。Node 24.12.0、pnpm 10.34.10、macOS。配布、ストア申請、実際の認可、外部設定の変更は行っていない。

## 操作の範囲

- Chrome と Edge 向けの [WXT](https://wxt.dev/guide/essentials/entrypoints.html) / Manifest V3。拡張ボタンで現在のページ、右クリックメニューで選択リンクまたは選択文字列を取得する。手入力も可能。URL と任意のスラッグを確認してから送信し、短縮URLをコピーまたは QR 表示できる。検索欄が空なら最近の有効リンクを 10 件ずつ表示する。クリップボードの読み取り、コンテンツスクリプト、閲覧履歴の取得は使わない。
- Raycast は macOS 向け。Create Short Link、Shorten Clipboard URL、Search Links、Favorite Links、Open Dashboard、Sign Out の6コマンド。クリップボードの読み取りは専用コマンドだけで、送信までに入力を確認できる。検索は入力を300ミリ秒待ってから問い合わせる。統計は API が未接続。
- 両方とも既存の管理 SDK による作成と検索だけを使用する。検索結果は短縮URL、タイトル、リンクID、転送先ホスト名に限定する。結果不明の作成は、同じフォームを開いている間、別の入力を挟んでも元のキーで再試行する。ページを閉じると未確定のキーも消えるので、再作成前に一覧を確認する。

## 設定と承認境界

標準ビルドには認可設定がない。ブラウザは [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) と contextMenus のみでホスト権限なし。Raycast も認証やダッシュボードを起動しない。#2 の専用クライアント検証が通るまで実接続しない。

承認された非公開ビルドだけで、ブラウザ用の `SHOUG_LINK_BROWSER_PUBLIC_METADATA` または Raycast 用の `SHOUG_LINK_RAYCAST_PUBLIC_METADATA` に公開クライアントの JSON メタデータを渡す設計。値はビルド成果物に含まれる。client secret、固定キー、トークンは渡さない。issuer、clientId、resource、redirectUri、authorizationEndpoint、tokenEndpoint、任意の revocationEndpoint のみを受け付ける。接続先は Staging 管理 API と同一チームの Access 発行元に限定する。認可とコード交換の両方に [resource](https://www.rfc-editor.org/rfc/rfc8707) を付け、[Access の S256 制約](https://developers.cloudflare.com/cloudflare-one/access-controls/authenticate-agents/) に合わない challenge はペアごと生成し直す。

- ブラウザの設定ありビルドでは issuer と管理 API の2ホスト、identity と storage を追加する。[identity.getRedirectURL](https://developer.chrome.com/docs/extensions/reference/api/identity) の oauth パスと完全一致しなければ接続しない。認証はサービスワーカーが担当し、拡張自身の popup.html からだけ処理を受ける。トークンは [storage.session](https://developer.chrome.com/docs/extensions/reference/api/storage) に限定し、再起動後は再接続が必要。選択URLは対象タブで一度だけ利用でき、有効時間は60秒。Edge で返る実際の redirect と登録互換性は未確認。
- [Raycast の PKCEClient](https://developers.raycast.com/api-reference/oauth) で AppURI の厳密な一致と S256 を確認し、state 照合とトークンの保管をホストに委ねる。Web 中継や OAuth 代理は使わない。複数コマンドからの資格情報更新は [supportPath](https://developers.raycast.com/api-reference/environment) の空の session.lock で排他する。強制終了後に残った場合、他のコマンドが停止したことを確認してから空のロックだけを削除する。設定画面からの直接ログアウトはコマンド側のロック外であるため、更新結果の保存直前にも旧資格情報の一致を再確認する。
- ロールバックはこの2クライアントを停止し、接続済みなら Sign Out またはログアウトでローカル資格情報を破棄する。サーバー失効が未確認の場合は別途確認が必要。Worker の設定や DB migration に変更はない。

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
