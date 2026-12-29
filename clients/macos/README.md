# shoug-link for macOS

macOS 15 以降向けの選択 URL 確認用ヘルパー。メールやメモなどのアプリ内で
URL を選択し、標準の「サービス」からそのまま確認画面に渡す。
元の文章や現在のクリップボードを変更せずに発行し、必要なときだけ短縮 URL をコピーできる。
既定の接続は無効。ユーザーの作業環境にはインストールしていない。

## 操作

1. 承認済みの検証版ではメニューバーのリンクアイコンから「共有と接続を確認…」を開き、システムブラウザで接続する。
2. テキストを選択できるアプリで Web URL を 1 件選択し、「サービス」から「shoug-link で URL を短縮」を選ぶ。
3. 転送先、特にクエリとフラグメントを確認する。確認画面で不要な部分を取り除ける。「元の URL に戻す」で選択時の URL に戻す。必要なら名前とスラッグも入力する。
4. 「短縮 URL を作成」を押す。必要なら「短縮 URL をコピー」を押す。
   明示的なコピー操作でシステムのクリップボードが書き換わり、OS の設定によってはほかの端末とも共有される。
5. 作成結果が未確認の場合は管理画面の最近のリンクを確認する。「同じ内容で再試行」では画面に表示した送信内容と初回の作成キーを再利用する。最初の送信から23時間が過ぎると再送しない。画面を閉じると入力やキーは残らない。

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
