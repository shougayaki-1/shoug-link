# SL-025 iOS 本体・共有・ショートカットのオフライン検証（2026-12-26）

対象は iOS / iPadOS 18 以降。#25 の実機受入は保留中。
[再現手順](../../clients/ios/README.md) と [設計 06](../design/06-integrations.md) を参照。

## 認証とデータ分離

- 接続の既定値は無効。専用の公開設定が揃い、署名時の Keychain プレフィックスを確認できる場合だけ
  検証環境向けクライアントを生成する。公開用設定として秘密を要求しない。
- 本体のシステムブラウザで PKCE S256 と state を使う。コールバック URL・状態・任意の
  発行元を照合する。OAuth エンドポイントは指定したチームホスト内、管理 API は検証環境に固定。
  トークンと API の通信ではリダイレクト追跡、Cookie 保存、URL キャッシュを無効化し、応答長を制限。
- 端末内でロック解除中だけ使える Keychain 項目を用いる。更新資格は本体専用。
  共有拡張が読む別項目にはアクセス資格のみを置く。ログアウト時は両方をローカルから消し、
  サーバー失効が未確認の場合は区別して表示する。
- 更新を本体内で一本化し、ログアウト後に遅延応答で再接続しない。作成の再送には同じキーを使う。
  本体で入力フォームを閉じた場合や OS が拡張を終了した場合のキーは保存しない。
  作成結果が不明なときは本体の最近のリンクを確認してから再実行する。

## 実測

Xcode 27.3、Swift 6.4.4、既存 iOS 27.2 ランタイムの隔離 iPhone 17 を使用した。

- 共通 Swift パッケージの合成試験 10 件が成功。認可応答の不一致、更新競合、ログアウト、
  共有拡張の更新拒否、作成キーと本文の再使用、スラッグ・リビジョン・短縮 URL の照合を含む。
  Core Image で生成した PNG を CIDetector で読み、短縮 URL と一致した。
- 合成ホストの XCUITest で未接続の共有を拒否し、接続、作成、コピー、QR 表示、一覧、
  検索語の入力、共有からの作成、ログアウト、再接続を操作した。NSExtensionItem と NSItemProvider から合成 URL を
  読み出した。ブラウザ応答・通信・資格ストア・クリップボードはメモリーで代替した。
  合成ホストはシミュレーター専用で、通常のアプリと拡張には含めない。
- 当初の QR 表示は下端がタブバーと重なった。専用シートに移し、検索欄も常時見える配置に変更。
  修正後の XCUITest は 51.528 秒で成功した。シートのスクリーンショット全体を CIDetector で
  読み取り、合成の短縮 URL 1 件と一致した。画像はリポジトリに含めていない。
- 本体と共有拡張の署名なしビルドを実行した。verify-default.py で
  OAuth 設定と署名が空であること、Web URL 1 件に制限した共有拡張が 1 件、
  明示した認証ポリシーを持つ App Intents が 6 件であることを成果物から確認した。

## 実機で残る検証と配布判断

1. #2 と #6 の検証環境で、正規の所有者認証と権限、専用クライアントのコールバックと
   Resource Indicators を確認する。設定変更・署名・認可は別途承認後に行う。
2. 署名済み本体と拡張を同じ実機で起動し、Safari から 1 件共有、内容確認、発行、
   コピー、貼り付け、実際の転送先を確認。端末ロック、資格期限切れ、本体で再認証、
   再度共有、ログアウト後の共有拒否を確認する。実機での Keychain 共有、App Intents /
   Siri、カメラ、iPad、VoiceOver は未検証。
3. [Apple のアカウント案内](https://developer.apple.com/help/account/basics/about-your-developer-account/)
   では Personal Team のプロビジョニングプロファイルは 7 日で期限切れとなる。
   必要な機能での発行可否と再署名の負担を実機で確認してから判断する。
   [TestFlight](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/)
   の各ビルドも最大 90 日。継続配布方法は未決定。プログラム加入、課金、配布、外部設定変更は行っていない。

問題があれば検証用クライアントを取り下げ、接続がある場合は端末でログアウトし、失効状況を確認する。
この実装にサーバーや DB の変更はない。

参照した Apple 一次資料は [ブラウザ認証](https://developer.apple.com/documentation/authenticationservices/authenticating-a-user-through-a-web-service)、
[Keychain の共有範囲](https://developer.apple.com/documentation/security/sharing-access-to-keychain-items-among-a-collection-of-apps)、
[Share Extension](https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/Share.html)。
