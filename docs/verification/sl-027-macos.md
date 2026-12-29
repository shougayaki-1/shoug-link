# SL-027 macOS 選択 URL ヘルパー（2026-12-26）

#22 の CLI と #26 の Raycast はコマンド入力やクリップボードからの発行に対応する。
このヘルパーでは、アプリ内で URL を選び「サービス」に渡して直接確認する操作に絞った。
元の文章を置換せず、既存のクリップボード内容を保ったまま短縮できる。
宛先や操作履歴をメニューバーに出さず、確認用パネルは 1 枚だけにする。
検索、統計や管理操作への新しい窓口、専用バックエンドは増やしていない。

## 実装と安全条件

- AppKit がサービスの呼出時に渡す専用ペーストボードから、選択テキストまたは Web URL を
  1 件受け取る。ファイルや資格情報付き URL、複数選択を拒否し、サービスのエラーには
  選択内容を含めない。システムの汎用クリップボードは読み取らない。
- 「短縮 URL を作成」を押すまで作成要求を送らない。応答が失われた場合は同じキーで再送し、
  別の選択による上書きを拒否する。作成中は終了を待ち、結果不明のまま破棄するときは確認する。
- #25 の Apple クライアントと OAuth 処理を共有する。macOS 固有のコールバック、
  専用の端末内 Keychain 項目を使用し、共有拡張用の資格を作らない。既定では接続無効。
- 独立レビューに基づき、認証操作ごとに識別子を照合し、キャンセル後の遅延応答による
  新しい認証への干渉を防いだ。接続確認中に画面を閉じた場合も選択 URL を消去する。

## 実測と再開

[再現手順](../../clients/macos/README.md) に従い、Xcode 27.3 と Swift 6.4.4 で検証。

1. 共通 Swift テスト 14 件成功。OS ごとのコールバック分離、認証中断後の再試行、
   更新競合、失効、短縮 URL 照合、QR 読取を含む。
   [Managed OAuth の公式形式](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/#token-format)
   に合わせ、任意で小文字の oauth: が付いた不透明なアクセス資格を合計 8192 バイト以内で扱う。
   内部のコロン、改行、空値、超過は拒否し、模擬 API への送信時にプレフィックスを維持した。
2. macOS 専用テスト 7 件成功。実際の専用 NSPasteboard とサービスメソッドを使い、
   異常入力、確認前の作成抑止、応答喪失と再送、コピー失敗の表示、ログアウト、設定を検証。
   合成の認証・通信・資格ストアを使用した。
3. 画面試験では幅 392 pt のライト表示と 600 pt のダーク表示で、確認画面の
   「接続する」「短縮 URL を作成」「短縮 URL をコピー」を順に操作した。
   画面外の透明な非アクティブパネル内にイベントを直接送り、各ケース 1 回の作成と
   別の一時ペーストボードの内容一致を確認した。合成画面の画像は公開していない。
4. 実装全体の SwiftPM Release ビルド、Xcode プロジェクトと設定の構文検査に成功。
   共通認証変更後、iOS 本体と共有拡張の署名なし Release も再ビルドし、
   初期設定無効と App Intents 6 件を再確認。

[Swift Build の macOS アプリ登録処理](https://github.com/swiftlang/swift-build/blob/main/Sources/SWBTaskConstruction/TaskProducers/OtherTaskProducers/ProductPostprocessingTaskProducer.swift)
を考慮し、macOS の Xcode アプリビルドと OS へのサービス登録は行っていない。
承認後に専用クライアントの認証、署名と Keychain、標準アプリでのサービス選択、
メニューバー起動、実際のコピーと転送を確認する。実利用での頻度と利便性は検証待ち。
検証版を取り下げる場合はログアウトと失効を確認し、配布先からアプリを取り除く。
サーバーやデータベースに変更はない。

参照した Apple 一次資料は [サービスの定義](https://developer.apple.com/documentation/bundleresources/information-property-list/nsservices)、
[サービスの受け取り](https://developer.apple.com/documentation/appkit/nsapplication/servicesprovider)、
[メニューバー](https://developer.apple.com/documentation/swiftui/menubarextra)。

## 選択後の編集と再試行（2026-12-29、#27）

選択範囲に不要なクエリやフラグメントがあると、従来の確認画面では取り除けなかった。
確認画面の中だけで転送先を編集し、選択時の URL に戻せるようにした。任意の名前とスラッグも一緒に指定できる。
サービスの再呼び出しで編集中の内容を上書きせず、作成ボタンを押すまでは送信しない。

未確認の作成では初回に送った URL 全文と指定した名前・スラッグを読み取り専用で表示する。
再試行にはその入力と同じキーを使う。初回送信から23時間が過ぎたら再送を止める。
判定と受領内容の照合は [Apple 共通の検証記録](sl-025-ios.md) を参照。
下書きはパネルごとのメモリーに限る。接続方式、OS 登録、既定の無効設定に変更はない。

[再現手順](../../clients/macos/README.md) で macOS の Swift テスト8件、SwiftPM Release ビルド、
plist・entitlements・Xcode プロジェクトの構文検査が成功。確認した内容は次の通り。

- 専用の一時ペーストボードで URL を受け取り、クエリとフラグメントを削除して名前を入力。
  不正なスラッグでは作成要求が0回、修正後に応答喪失を挟んだ再試行でキーと要求本体が初回と一致した。
  再試行中に遅れて届く入力変更を模擬し、表示した送信内容を優先することと元の選択範囲が変わらないことを確認。
- 非アクティブパネルの幅392 pt（ライト）では応答を1回失わせた。結果未確認の段階でコピー先が空のまま、
  「同じ内容で再試行」後に短縮 URL だけをコピーできた。幅600 pt（ダーク）は通常の作成とコピーが成功。
  画像で入力欄、未確認時の全文、操作ボタンの配置を確認した。一般のクリップボードには触れていない。

SwiftUI の [Bindable](https://developer.apple.com/documentation/swiftui/bindable) と
[文字列の選択](https://developer.apple.com/documentation/swiftui/view/textselection(_:))、ローカル SDK を参照。
実アプリの起動・登録、他アプリのサービスメニュー、実環境での認証・コピー・転送は引き続き未確認。
