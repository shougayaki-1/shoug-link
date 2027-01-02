# MCP Apps: アクセス分析

## 利用方法

MCP Apps 対応のチャットで「過去30日間のアクセス分析をグラフで表示」のように依頼する。新しい読み取り専用 `show_analytics_dashboard` は期間（JST、最大90日）と任意のリンクIDを指定し、既存の分析と同じ集約結果を返す。MCP Apps を表示できないクライアントでもテキスト・structuredContentが利用できる。データ取得専用3ツールの契約は変更しない。

UIは連続した集計期間、推定転送数、日別推移、上位10リンクを表示する。期間は今日（JST）、7・30・90日、任意の開始日と終了日で選択できる。任意期間はフォーム送信を使わず「表示」ボタンで同じ読み取り専用経路を呼ぶため、scriptのみ許可されたホストでも操作できる。期間選択やランキングからの詳細表示はホストの標準 tools/call で既存の read-only 分析ツールを呼ぶ。欠測値を0に置換せず、部分記録・サンプリング・計測上限は必要時に表示する。ホストのテーマ・モバイル幅に対応し、表による数値確認も可能。

## 境界

- 公式 SDK `@modelcontextprotocol/ext-apps@2.2.0` を固定し、既存 MCP SDK 2.6.0 と組み合わせる。
- Provider OAuth の既存 `mcp:analytics` scope と有効化フラグの両方を用いる。集約結果は既存 Admin RPC で本人/権限/期限を再確認する。別の認証経路、native・Webの変更、追加権限はない。
- `ui://shoug-link/analytics-dashboard.html` だけを公開。HTML/CSS/JSはビルド時に一つにまとめられ、機密情報・個人データ・API資格情報を埋め込まない。CSPは外部通信・外部埋込なし。UIは標準 App bridge で分析3ツールのみを呼び、直接HTTP・外部CDNを利用しない。
- 分析結果のリンクは合成・実環境ともslugのみを表示し、転送先URL・生ログ・閲覧者・個人情報は取得しない。

## 検証

- `pnpm --filter @shoug-link/mcp-worker test:provider` ：合成のみの公式OAuth Provider/Cloudflare Workers、独立Admin/Native RPC、旧スコープ、既存工具、正式MCPリソース、集約一致と権限撤回を検証。
- `pnpm --filter @shoug-link/mcp-worker exec node --test test/analytics-app.browser.mjs` ：公式 AppBridge を用いた sandboxed iframe、Chromium と WebKit。選択期間、任意期間（すべてのリンクと指定リンク、クリック・キーボード操作、逆転/91日/未来/空欄の拒否）、今日（JST）、ランキングから個別分析、失敗時の過去表示削除、モバイル、ダーク、ホスト機能非対応、欠測不明、外向き通信なしを検証。
- `SHOUG_ANALYTICS_SCREENSHOTS` を設定すると合成画面のスクリーンショットを保存する。
- 実ChatGPT製品への接続/レンダリングおよびステージングでの本人認証は別途受入対象。上記はローカル合成ホストとDBの証跡であり、実ChatGPTや本番での合格を意味しない。

公式仕様：[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)、[公式SDK](https://github.com/modelcontextprotocol/ext-apps)、[OpenAI ChatGPT UIガイド](https://developers.openai.com/plugins/build/chatgpt-ui)。
