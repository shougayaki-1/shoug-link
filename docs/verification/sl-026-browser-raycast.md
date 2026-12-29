# #26 ブラウザ拡張と Raycast の検証

基点は #59 の 5c1c2f0。Node 24.12.0、pnpm 10.34.10、macOS。配布、ストア申請、実際の認可、外部設定の変更は行っていない。

## 操作の範囲

- Chrome と Edge 向けの [WXT](https://wxt.dev/guide/essentials/entrypoints.html) / Manifest V3。拡張ボタンで現在のページ、右クリックメニューで選択リンクまたは選択文字列を取得する。手入力も可能。作成後や検索結果から短縮URLをコピーまたは QR 表示できる。検索欄が空なら最近のリンクを 10 件ずつ表示する。「お気に入りのみ」を選んで検索すると絞り込める。クリップボードの読み取り、コンテンツスクリプト、閲覧履歴の取得は使わない。
- Raycast は macOS 向け。Create Short Link、Shorten Clipboard URL、Search Links、Favorite Links、Open Dashboard、Sign Out の6コマンド。クリップボードの読み取りは専用コマンドだけ。検索は入力を300ミリ秒待ってから問い合わせる。リンク別の分析は検索結果やお気に入りから開く。
- どちらも作成時に URL と任意の名前・スラッグを確認できる。作成と検索には管理 SDK を使用する。検索結果の画面には短縮URL、タイトル、転送先ホスト名、お気に入りと公開期間を渡し、リンクIDで行を区別する。転送先のパス、クエリ、フラグメント、説明は渡さない。作成結果が不明なときは、同じフォームを開いたまま「最近のリンクを確認」を選ぶ。再試行は初回送信から23時間未満で同じ入力に限る。フォームを閉じると未確定のキーも消えるので、再作成前に一覧を確認する。

## Raycast でリンク別の転送数を確認する（2026-12-29、基点 63bb4f0）

1. Search Links または Favorite Links で主URLのドメインと短縮名を確認し、その行の ⌘K から「前日までの7日間の分析」を選ぶ。一覧表示や「リンクを確認」だけでは分析を取得しない。
2. 日本時間の開始日と終了日を確認する。別名を含むリンク全体の転送数、うち推定ボットの件数、日ごとの転送数と集計状態が分かる。当日は含めない。「分析を再読み込み」は押した時点で期間を計算し直す。
3. 「一部のみ」「欠測」「未集計」やサンプリングのある期間は観測範囲の値として読む。未観測の日は日別に「未観測」と表示する。未観測を含み、ほかの日の値がすべて0か未観測なら合計は「不明」とする。[日別集計の扱い](sl-013-analytics-db.md)に従い、完全に集計した非サンプルの日は記録がなくても0回と分かる。

標準ビルドでは接続設定がなく利用できない。接続済みでも `links:read` と `analytics:read` の両方が必要。認証の失効、閲覧権限の不足、分析サービスの停止や未設定を区別して案内する。リンクや集計を確認できなければ、戻って一覧を更新し、選び直す。機能の有効化や権限の追加は行っていない。

SDK が `GET /api/v1/links/:id/analytics` に日付の両端だけを渡し、リンクID、短縮名、タイムゾーン、日順と日数、転送数と品質の整合を照合する。時間別や内訳の混入も拒否する。Raycast 専用の読み取り口を共通処理の同じ待ち行列で実行し、ブラウザ拡張のメッセージには追加しない。戻る操作で読み取りを中止し、更新中や失敗時に前回の数値は表示しない。分析結果を保存、コピー、ログ出力しない。

通常検査は `pnpm typecheck`、`pnpm build`、`pnpm test` で332件成功。Chrome、Raycast に加えて Edge 向けのビルドも確認した。初回の一括検査では CLI のローカル待ち受けに制限があったため、127.0.0.1 を使用できる環境で通常試験を再実行した。合成データで、日本時間の月替わりとうるう日、ID・短縮名・日付・品質の不一致、ブラウザ拡張用の受付での拒否、待ち行列内の取り消し、応答前のログアウトを確認した。

`pnpm --filter @shoug-link/browser-extension exec node --test test/raycast.browser.mjs` は4件成功。外部通信を遮断した一時 Chromium と合成ホストで、戻った後に同名の別ドメインを開いても最初の応答が混ざらず、観測分19回・うち推定ボット3回と表示された。再読み込み中・403・503で数値は残らなかった。お気に入りでは7日とも0回のケースと、6日が0回で1日欠測のケースを区別できた。実機の表示・キー操作、実認可・実API、配布は未検証。

[Raycast の操作順](https://developers.raycast.com/api-reference/user-interface/action-panel)では先頭2件に Enter と ⌘Enter が割り当てられる。分析を既存の操作の後ろに置いた。合成ホストでは通常の行、公開開始前、期限切れ、表示中に期限が切れた場合に、従来の先頭2件が変わらないことを確認した。

**実接続前の残課題**　分析の読み込み中に別コマンドでログアウトすると応答を破棄するが、応答が戻る前に再接続まで終わると以前の集計が返る場合がある。メモリー内の合成クライアントで確認した。接続の有無だけでは操作時と同じ接続かを区別できない。実利用前に接続切替時の破棄を認証側と併せて確認する。標準ビルドでは接続を無効にしたまま、認可処理や設定は変更していない。

Context7 は月間上限のため [Raycast Actions](https://developers.raycast.com/api-reference/user-interface/actions)、[Form.Description](https://developers.raycast.com/api-reference/user-interface/form)、[React の応答破棄](https://react.dev/reference/react/useEffect) と固定した型定義を確認した。

## 作成に成功した入力を見分ける（2026-12-29、基点 7acfd8e）

同じ転送先と自動生成のスラッグで、名前だけが違う2件の結果が不明になった。変更前はどちらを再試行しても、拡張と Raycast の成功画面に今回の名前が出なかった。

成功時に、今回の送信内容の名前を短縮URLと一緒に画面内に保持する。作成APIの応答に名前は含まれないため「送信した名前」と表示する。前後の空白は送信時に除かれる。名前が空ならこの欄は表示しない。拡張では長い名前の先頭と末尾を示し、「名前の全文」で展開できる。コピーと QR には短縮URLだけを使う。

合成データで2件の再試行と別の下書きを切り替え、2件の名前と発行されたURL、続く名前なしの結果を確認した。拡張は 320 × 550、文字サイズ125%で512文字の名前を展開しても横にあふれず、検索欄に別の語を入力して作成画面に戻っても送信時の名前が残った。コピー前後の QR を読み取り、両方とも選択した短縮URLに一致した。Raycast は合成ホストで名前の全文とコピー対象を照合した。

共通処理・拡張・Raycast の型検査とビルド、Edge 向けビルド、通常試験26件が成功。`clients/browser-extension` で `node --test --test-concurrency=1 test/popup.browser.mjs test/raycast.browser.mjs` の9件が成功した。一時 Chromium と合成ホストを使用し、実際の Raycast の折り返しやキー操作、実認可、実API、一般クリップボードは未検証。API、権限、接続設定、配布に変更はない。

Context7 は月間上限に達していたため、[Raycast の Form.Description](https://developers.raycast.com/api-reference/user-interface/form) と [React のイベントと状態](https://react.dev/learn/state-as-a-snapshot) を公式資料で確認した。

## 未確認の作成に戻る（2026-12-29、基点 30ba58b）

同じ転送先の2件を別の名前・スラッグで作成し、どちらも応答を失うと、従来は前の入力を自分で再現するまで再試行できなかった。初回の明確な拒否にもキーが残り、23時間後は同じ入力が結果不明として扱われていた。

1. 別の入力に切り替えたら、拡張は作成画面の「入力を戻す」、Raycast は作成画面で ⌘K の「入力を戻す」を開く。別件が成功した画面からも選べる。番号、スラッグ、名前、転送先ホストで候補を見分ける。長い名前は先頭と末尾を表示する。
2. 選択すると送信時の入力が戻る。選択だけでは作成もコピーもしない。書きかけの入力は「下書き」から戻せる。候補はこの画面のメモリーに限る。画面を閉じた場合や拡張でログアウトした場合は復元できない。
3. URL と名前の全文を確認し、「最近のリンクを確認」で作成済みかを調べる。未作成なら「同じ内容で再試行」を選ぶ。送信中は切り替えられない。既に再試行期限を過ぎた入力は確認だけでき、時計を戻しても再送できない。

初回に管理 API から正しい形式の拒否応答（400、401、403、409、413、415、422、429）を受けたときだけ、拒否された操作のキーを外す。構造を確認できない応答や通信失敗、過去に一度でも結果不明だった作成への後発の拒否では、初回の本文・キー・期限を維持する。

共通処理・拡張・Raycast の型検査とビルド、Edge 向けビルドに成功。対象の通常試験は共通19件、拡張3件、Raycast 2件。`clients/browser-extension` で `node --test --test-concurrency=1 test/popup.browser.mjs test/raycast.browser.mjs` も5件成功した。合成画面で、同一転送先の A・B、未送信の下書き、送信中の切り替え防止、A の成功後に B を選ぶ操作を確認。送信順は A、B、A、B で、各再試行のキーと本文は元のものに一致した。初回拒否後は24時間後も新しいキーで送れた。拡張は幅380px・320pxとも横スクロールがなかった。

Context7 は月間上限のため、実装前に [Raycast のフォーム](https://developers.raycast.com/api-reference/user-interface/form)・[アクション](https://developers.raycast.com/api-reference/user-interface/actions)・[アクションパネル](https://developers.raycast.com/api-reference/user-interface/action-panel)、[React の参照](https://react.dev/reference/react/useRef)、[Chrome のポップアップ](https://developer.chrome.com/docs/extensions/develop/ui/add-popup)と固定版の型定義を確認した。検証には一時 Chromium プロフィールと合成 Raycast ホストを使用。実際のツールバー、Raycast 本体の表示・キー操作、実認可、実 API、OS クリップボードは未確認。権限、接続設定、配布状態に変更はない。

拡張で入力を戻した直後に別の欄を編集すると、遅れて URL 欄にフォーカスが移る現象も再現した。[描画前にフォーカスを合わせる](https://react.dev/reference/react/useLayoutEffect)よう変更し、入力直後の3項目を照合する試験を追加。拡張単独でも3回連続で成功した。

## 既存リンクの再利用（2026-12-29、基点 fb82637）

1. ブラウザは「検索・最近のリンク」、Raycast は Search Links または Favorite Links を開く。通常検索では名前、スラッグや転送先などを検索できる。秘密を含む文字列は入力しない。Raycast は入力を止めると通常検索を送信する。
2. 主リンクの短縮URLが分かる場合は、`https://` から末尾のスラッグまで貼り付け、「短縮URLで探す」を選ぶ。Raycast はアクションから選ぶ。通常検索の上限は256文字。257～326文字の正規の主URLは直接「完全一致」になる。転送時と同様に英字の大小は区別しない。クエリ、フラグメント、追加パスが付いたままの文字列からスラッグは推測しない。
3. 「続きを探す」は未確認の候補があるときに使う。1操作で既存の一覧 API をスラッグで最大200件分検索し、主URL全体が一致した行だけを表示する。お気に入り条件は維持する。停止中、削除済み、別名の逆引きは対象外。検索中の追加・変更で候補の順序が変わることがある。
4. 短縮URLのドメインを確認してコピーする。長い名前はブラウザの「名前の全文」、Raycast の「リンクを確認」で読める。開始前の告知に使う場合は「開始前のURLを使う」または「開始前のリンクを確認」から明示的にコピーする。終了時刻に達したリンクはコピーと QR 表示の対象から外す。

公開期間は一覧で受け取った開始・終了と端末時刻から表示する。開始時刻を含み、終了時刻は含まない。停止や期間の変更は次の取得時に反映される。実際に転送可能か、残り回数やパスワードなどの条件を満たすかは判定しない。転送先や短縮URLへのアクセスは行わない。

ブラウザは検索中でも入力、条件変更、中止、作成への切り替えができる。中止すると送信済みの応答を破棄し、次の候補を自動取得しない。送信済みの通信は完了またはタイムアウトまで継続する場合がある。検索タブへ戻ると確定済みの条件とページを再取得する。作成結果が不明なときの「最近のリンクを確認」は絞り込みを外して先頭を取得する。再試行で23時間経過または初回より前への時計の変化を検知した操作は、同じフォームで時計を補正しても再送できない。

### 合成データでの確認

修正前は幅320pxで長い同名の行が約493pxを占めた。主URL全文を検索しても同じスラッグの候補が見つからず、検索待ちには入力と作成の両方が無効になった。公開期間の情報は画面に届かず、期限切れでもコピーできた。

12月29日の追加確認では、完全一致を選んだ場合だけ、入力した主URLのASCII英字を小文字にして照合する。通常検索には入力した文字列を使い、メッセージとAPI応答では正規のURL形式を要求する。[英字に変換され得る記号](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RegExp/ignoreCase#description) やパーセント符号化を含む入力は完全一致の対象外。MV3 と合成 Raycast で大文字の主URLを入力し、同じスラッグの別ドメインを除外して正しい短縮URLだけをコピーできた。MV3 は最長326文字でも確認した。

下記の追試と同じ環境で依存を固定し、オフラインでインストールした。Chrome・Edge・Raycast のビルドと3パッケージの型検査、通常20件（共通15、拡張3、Raycast 2）、拡張の `test:browser` 3件（MV3 親子2件と Raycast 合成画面1件）が成功した。

- MV3 の一時プロフィールで幅320×550と380×590、明色・暗色、文字サイズ125%を確認。512文字の同名リンクでも別ドメインを同時に見比べられ、326文字のURLは折り返してコピーできた。お気に入り、該当行以外の非表示、続きの取得失敗と同じ位置からの再試行、中止・再入力後の遅延応答と403、開始前の明示コピー、終了時刻ちょうどでコピーを拒否して開いた QR が消えること、時計補正後の作成再送抑止を確認した。
- Raycast 用の React 画面は拡張側の既存の Playwright と Vite で実行した。ホスト、通信、クリップボードは合成処理に置換。古い行のアクション、遅延応答、同名別ホスト、続きの再試行、開始前・期限切れを確認した。別途一時ホストで、作成の再試行期限を過ぎても最近のリンクを開けること、時計を戻して入力し直しても再送されないことを確認した。ネイティブのレイアウト、実機のアクション順、OS のクリップボード、実認可、外部 API と配布は未検証。

Context7 は月間上限のため、固定した型定義と [Raycast List](https://developers.raycast.com/api-reference/user-interface/list)、[Actions](https://developers.raycast.com/api-reference/user-interface/actions)、[Clipboard](https://developers.raycast.com/api-reference/clipboard)、[React の応答破棄](https://react.dev/reference/react/useEffect)、[タイマーの上限](https://developer.mozilla.org/en-US/docs/Web/API/Window/setTimeout)、[Playwright の拡張テスト](https://playwright.dev/docs/chrome-extensions)を確認した。

### 時刻の補足

一覧の開始・終了が両方とも明示的な `null` なら期間指定なし。項目が欠けていて、判明している開始前や期限切れにあたらないときは公開期間の未確認を示す。再試行の経過は初回の端末日時と [単調増加するタイマー](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now) で測り、どちらかが23時間に達すると同じ操作を再送できない。時計が初回より後の時刻へ補正されても経過時間だけで止まることを確認した。

最終確認では通常のワークスペース試験327件、Chrome・Edge・Raycast のビルドと合成ブラウザー試験3件が成功した。実機でのスリープと時計補正の組み合わせは未検証。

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
