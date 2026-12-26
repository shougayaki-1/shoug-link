# shoug-link for macOS

macOS 15 以降向けの選択 URL 確認用ヘルパー。メールやメモなどのアプリ内で
URL を選択し、標準の「サービス」からそのまま確認画面に渡す。
元の文章や現在のクリップボードを変更せずに発行し、必要なときだけ短縮 URL をコピーできる。
既定の接続は無効。ユーザーの作業環境にはインストールしていない。

## 操作

1. 承認済みの検証版ではメニューバーのリンクアイコンから「共有と接続を確認…」を開き、システムブラウザで接続する。
2. テキストを選択できるアプリで Web URL を 1 件選択し、「サービス」から「shoug-link で URL を短縮」を選ぶ。
3. 送信先を確認し、「短縮 URL を作成」を押す。必要なら「短縮 URL をコピー」を押す。
   明示的なコピー操作でシステムのクリップボードが書き換わり、OS の設定によってはほかの端末とも共有される。
4. 確認が取れない場合、同じ画面で再試行すると同じ作成キーを再利用する。画面を閉じる前に管理画面で作成結果を確認する。

## 開発時の確認

このディレクトリから次のコマンドを実行する。Xcode 付属の Swift とローカルの
apple-core だけを使う。アプリの起動やユーザーのサービス登録は行わない。

```sh
swift test --package-path ../apple-core
swift test
swift build -c release
plutil -lint Config/AppInfo.plist Config/App.entitlements ShougLinkMenu.xcodeproj/project.pbxproj
```

画面試験は macOS のグラフィカルセッションで非アクティブなテストパネルを使う。
合成画像の確認が必要な場合だけ SL_TEST_SCREENSHOTS=1 を付けて swift test を実行する。
画像は一時ディレクトリに限定し、公開リポジトリには含めない。

## 実環境検証は保留

ShougLinkMenu.xcodeproj は承認後のアプリ化に使う。署名と接続は無効のまま。
Xcode のアプリビルドには Launch Services 登録処理が含まれるため、
この段階の検証には SwiftPM の同一ソースを使用する。Xcode の署名、インストール、OS 登録、
OAuth クライアント作成や権限付与はこの手順に含めない。

macOS 専用の公開設定名は Config/AppInfo.plist の SL_MAC_ で始まる変数。
iOS とは別の公開クライアント、登録先 org.shoug.link.macos.staging:/oauth/callback、
署名由来の専用 Keychain グループを想定する。秘密鍵・トークン・client secret は設定しない。
受入の残りは [検証記録](../../docs/verification/sl-027-macos.md) を参照。
