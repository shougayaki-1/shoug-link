# 本人の iPhone で「共有 → 発行 → コピー → 転送」を確認する

開発用。普段の Web、本番 Worker、実データは変更しない。

**接続の前提**：管理 API の本人限定 Access とネイティブ公開クライアントが必要。Web ログイン済みであることや、OAuth のコード交換だけでは接続成功としない。公式 Provider の native 専用 /api/v1/session で本人と read grant を受理できてから利用する。検証 API で実際に本人の読み取り、更新または再認証、失効後の拒否が確認できていなければ本番には接続しない。Web Cookie・固定 API キー・MCP 専用のクライアントを流用しない。

1. 検証環境の専用クライアントに、戻り先 `org.shoug.link.staging:/oauth/callback`（スラッシュ1本）と PKCE S256 を登録。公式 Provider の native API は `https://mcp-dev.link.shoug.org/api/v1` に固定。発行元は同じステージングホスト、認可 `/authorize`、トークン・失効 `/oauth/token`、resource `/api/v1`、権限 `native:read native:create offline_access`。本体からだけ資格更新を行う。MCP の public client は流用しない。この設定を行う人は、Cloudflare の変更承認があることを確認する。
2. `Config/DeviceStaging.xcconfig.example` を `Config/DeviceStaging.local.xcconfig` にコピーし、承認済みの公開クライアント情報と Xcode の本人の開発チームを設定する。秘密・パスワード・トークンは含めない。アプリ本体と共有拡張には同じファイルを渡す。
3. 本人の端末での開発用インストールを選んだ場合のみ、Mac の Xcode に本人の Apple Account でログインし、iPhone をペアリングして必要なら Developer Mode をオンにする。両ターゲットを同じチームで署名し、同じ Keychain プレフィックスを使う。本体の ID は `org.shoug.link.staging`、共有拡張は `org.shoug.link.staging.share`。更新用資格は本体のみ。署名できなければ設定を取り除いて回避しない。署名資格の新規作成、実機登録・管理設定変更は別途本人の承認が必要。
4. 以下は **すでに対象端末・両ターゲットのプロファイルが準備できた場合のみ** の実行例。端末の識別子は Mac 上で選び、チャットや記録には貼らない。

```sh
# clients/ios から実行。DEVICE_ID は本人の iPhone（シミュレーターではない）。
xcodebuild -project ShougLink.xcodeproj -scheme ShougLink -configuration Debug \
  -destination "platform=iOS,id=$DEVICE_ID" -derivedDataPath /tmp/shoug-link-device \
  -xcconfig Config/DeviceStaging.local.xcconfig -disableAutomaticPackageResolution \
  CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=YES build
xcrun devicectl device install app --device "$DEVICE_ID" \
  /tmp/shoug-link-device/Build/Products/Debug-iphoneos/ShougLink.app
```

**実機での合格条件**（合成 URL を使い、本人の実リンクの一覧や画面を記録しない）：

- 本体「接続」で本人が認証し、認可画面からアプリに戻る。秘密を手入力させない。
- Safari で合成の転送先を開く →「共有」→「shoug-link で短縮」（初回は「その他」）。共有元 URL を確認でき、発行前に閉じてもリンクは増えない。
- 「短縮URLを発行」→「コピーして完了」→ Safari に戻る。貼り付けた短縮 URL を開くと、元の転送先に着く。共有画面の「完了」だけではクリップボードを変えない。
- 本体からログアウト後、再共有は発行できず、再接続後は使える。期限切れでも共有拡張自身は更新しない。

**配布の違い**：[無料 Personal Team](https://developer.apple.com/help/account/basics/about-your-developer-account/) では自分の端末で試せるが、プロファイルは7日で期限切れになり再ビルド・再インストールが必要。[Keychain sharing](https://developer.apple.com/help/account/reference/supported-capabilities-ios/) は無料チームでもサポートされる。App Groups は使用していない。TestFlight・App Store 配布はこの手順に含めない。継続配布が必要なら既存の有償チームの利用可否を先に確認する（[Apple Developer Program](https://developer.apple.com/jp/programs/enroll/) は年99米ドルまたは現地相当額）。Apple の署名期限は Shoug Link Web のログイン有効期間とは独立。

確認済み（2027-01-01、基点 `6175d74`）: Xcode 27.3 の未署名 Release で共有拡張 1 件・App Intents 6 件・接続無効を確認。疑似の公開設定を渡した Debug で本体と共有拡張の設定が一致し、署名なしでは Keychain プレフィックスが付かないことを確認。Apple 共通の合成試験 43 件は成功、実際の共有入力コードを Mac 上で動かし、HTTPS 1 件（クエリ・フラグメント付き）を保持し、複数 URL・ファイル・空入力を拒否した。共有の「コピーして完了」などのUI試験はビルド済み。iOS シミュレーターのランタイムは未導入のため、その試験を実行した結果ではない。物理 iPhone の Safari、システムのクリップボード、実認証、実転送、配布は未確認。
