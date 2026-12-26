# shoug-link for iOS and iPadOS

iOS 18 以降向けの検証用プロジェクト。標準の ShougLink スキームには接続先の認可設定がないため、認証とリンク操作は実行しない。ローカル Swift package 以外の依存はない。

## 使い方と制約

接続は本体から始める。URL と任意スラッグを確認してから短縮すると、結果をコピー、共有、QR 表示できる。コピーは端末内限定で10分後に期限切れ。検索タブには最近の有効リンクを最大20件ずつ表示する。検索は入力後に実行し、お気に入りだけにも絞り込める。転送先のクエリとフラグメントは一覧に出さない。

共有拡張は Web URL を1件受け取って確認画面を表示する。未接続・期限切れの場合は一度閉じ、本体の接続画面から更新またはログアウトして再接続する。拡張内での OAuth とトークン更新は行わない。作成要求の結果が不明な場合は一覧を確認する。同じフォーム内では入力を変えても元の未確定の作成キーを保持する。フォームを閉じるかショートカットを別途実行した場合は新しい操作になる。

App Intents は作成・検索・URL 取得・コピー・PNG QR 生成・管理画面を開く操作に対応する。作成には明示確認、すべての操作に端末の認証を求める。Siri やショートカットから扱う名前付きデータは短縮URLと識別子に限る。

## ローカル検証

Xcode の開発者ディレクトリを選んだシェルで、このディレクトリから実行する。署名、実機、シミュレーターランタイムの追加は不要。

```sh
swift test --package-path ../apple-core
xcodebuild -project ShougLink.xcodeproj -scheme ShougLink -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath DerivedData \
  -disableAutomaticPackageResolution CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
python3 verify-default.py DerivedData/Build/Products/Release-iphoneos/ShougLink.app
```

UI 試験は既存ランタイムを使用する隔離シミュレーターを指定する。`SIMULATOR_ID` はその端末の ID。OfflineUITests は専用アプリを起動し、認可画面、通信、資格ストア、クリップボードを合成データで代替する。実際に使用する SwiftUI 画面と共有項目の読み出し処理、OAuth、管理 API クライアントを使う。合成ホストは実機向けにコンパイルできず、ShougLink には組み込まれない。

```sh
xcodebuild -project ShougLink.xcodeproj -scheme OfflineUITests \
  -destination "platform=iOS Simulator,id=$SIMULATOR_ID" -derivedDataPath DerivedData \
  -disableAutomaticPackageResolution -parallel-testing-enabled NO \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO test
```

## 実機検証の前提

#2 の専用 OAuth アプリと本人限定の権限、iOS のコールバック許可、Access の実際の検証、両ターゲットの署名と Keychain グループを承認後に確認する。既定のプロジェクトでは署名を無効にしている。署名・課金・配布・外部設定はこの手順で行わない。

接続する場合の公開ビルド設定は SL_ISSUER_HOST、SL_PUBLIC_CLIENT_ID、SL_RESOURCE_PATH、SL_AUTHORIZATION_PATH、SL_TOKEN_PATH、必要な場合は SL_REVOCATION_PATH。両ターゲットで同じ公開値を使う。検証用の管理 API と同一チームの Access 発行元、登録した `org.shoug.link.staging:/oauth/callback` に限定する。値は Info.plist に入る。秘密鍵、トークン、client secret は設定しない。署名済みの AppIdentifierPrefix がない場合も接続を無効にする。

実測と未確認事項は [検証記録](../../docs/verification/sl-025-ios.md) を参照。
