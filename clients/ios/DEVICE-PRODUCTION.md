# 本人の iPhone 用・本番接続版

既に利用者本人の iPhone に入っている開発用アプリを更新する。同じ App ID、既存開発用証明書と2つの本人端末専用プロファイルを使用し、別の App ID・新証明書・端末追加・App Store 公開は不要。本体と拡張を同じチームで署名する。ステージングと本番のアプリを同時インストールしない。

## 接続の境界

- `Config/DeviceProduction.xcconfig.example` を Git 対象外の `DeviceProduction.local.xcconfig` に複製し、本番 native 専用の登録済み公開 client ID のみを埋める。
- `SL_AUTH_MODE=native-provider-production`。発行元 `https://mcp.link.shoug.org`、resource `https://mcp.link.shoug.org/api/v1`、認可 `/authorize`、token・失効 `/oauth/token`、既存の厳密な戻り先 `org.shoug.link.staging:/oauth/callback`。scope は `native:read native:create offline_access`。
- ステージングの `native-provider` 設定、管理 Web、他クライアントは変更しない。どちらの環境も設定に秘密を含めない。Keychain のアカウントは issuer/client/resource/callback/scope を基点に分離する。ステージングの資格情報は本番へ転用しない。本番版の管理画面リンクは `https://link.shoug.org/`、検証版は `https://link-dev.shoug.org/` とする。
- 本体だけが更新資格を保持する。公式 Provider の native grant の最大7日、短時間 access 15分を維持（本番サーバーの正式設定・本人による受入後に有効）。本体を前景に開いたとき、access の残りが60秒以内なら更新して共有用の access-only 項目を取り替える。期限切れの共有拡張から refresh 資格を使わない。本体を一度開いて、接続期間内なら自動更新されてから再共有できる。7日間ずっと共有拡張が単独で認証できるという意味ではない。

## 署名と受入

1. 既存の本人端末用本体・共有拡張のプロファイルと有効な証明書を Mac で照合する（対象端末、期限、App ID、Keychain 共有グループ）。
2. 本番接続設定を両ターゲットに同じ値で適用。手動署名で本体・拡張それぞれの承認済み `PROVISIONING_PROFILE_SPECIFIER`、既存 `DEVELOPMENT_TEAM` と有効 `CODE_SIGN_IDENTITY` をローカルで使用。通常の `ShougLink` スキーム、Debug、iOS 実機用 SDK、`CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=YES`。自動で証明書・端末を作らせる `-allowProvisioningUpdates` は使用しない。
3. 署名した両方の埋込プロファイルと有効期限・対象端末・同一証明書の一致を確認し、codesign の strict/deep 検証と、実物 Info.plist の同じ固定本番公開設定、本体に専用＋共有、拡張に共有グループのみの entitlement を確認。
4. 統合CI合格と本番の公式Providerの正規接続準備の確認後に、既存の本人端末だけへ更新インストールしてアプリの存在を読戻す。
5. 本人が新しい本番認可を1回だけ行う。本体の `/api/v1/session` による実認可確認を通過して利用画面が開く。既存データを変更しない範囲で検索・閲覧を確認する。実機発行の業務フローは別環境で受入済みの成果を再利用し、本番での意図しないテストリンク作成を行わない。

App ID は開発版の既存識別子を使うため内部名に staging が残るが、本番の接続先・資格情報・画面表示は別である。将来 App Store 配布が必要になった時は、その別工程で検討する。プロファイル・証明書の期限更新が必要な場合は Xcode の通常手続で本人承認の下で更新する。
