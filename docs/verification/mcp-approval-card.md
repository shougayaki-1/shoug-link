# MCP Apps 変更申請カード

## 業務導線

重要操作の提案を受け取るか、`show_pending_approval` で既存申請を表示する。カードには対象、現行版、変更前後、期限、最新の申請状態を表示する。承認・却下ボタンは正式管理画面の当該申請のみを開く。Webで本人確認と承認・却下を行い、チャットに戻ると状態を再取得できる。期限切れ、却下、競合、反映済みのカードから再実行しない。カードから呼べる操作は同じ申請の読み取りのみ。

転送先にはホスト名だけを表示し、完全なURLは正式Web画面で確認する。名称やタグなどはテキストとして描画する。正式管理画面のリンクは固定の環境別HTTPSオリジンと一致する申請IDを検証する。カード自身の直接通信、外部画像、秘密情報の入力は不要。

## 権限と本人確認

MCP Apps標準AppBridgeを利用する。ツール注釈やUIからのクリックは、サーバーが検証できる独立した本人承認証跡ではない。独立本人承認の既存Web導線とデータベースの承認処理はそのまま用いる。ChatGPTの外部リンク表示が拒否または非対応の場合、正規URLを手動で開く案内に切り替える。不明なURLには移動しない。

- MCP Apps: https://modelcontextprotocol.io/extensions/apps/overview
- App.openLink: https://apps.extensions.modelcontextprotocol.io/api/classes/app.App.html#openlink
- ChatGPT Apps SDK: https://developers.openai.com/plugins/reference

## 独立候補の合成確認

- Admin投影：4件。保存された前後差分、同一ホスト内転送先変更、機微なURL部分の不出力、終端状態、欠落データを確認。
- MCP Appsホスト：ChromiumとWebKit、デスクトップと390pxダーク画面。3件。提案から表示・正規Webへ移動・反映状態確認、却下状態、リンク拒否時の代替、誤った申請/URL・期限切れ・読取不可時の操作停止を確認。合成ホストが公開する操作は読み取りのみ。実際のMCP Apps SDKによるiframe通信を使用。
- 統合Provider、実ChatGPT、正式Web承認の一気通貫試験は統合担当に引き継ぐ。画像は合成データ。独立候補からステージング/本番変更や実業務データ処理は行っていない。
