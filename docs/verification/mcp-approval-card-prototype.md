# チャット内の承認カード（合成UI試作）

MCP Apps公式AppBridgeとsandboxed iframeで、変更前後の値・対象リンク・現在の版・期限を並べ、承認とキャンセルを選択する操作感を検証した。PCとスマートフォンの両方で動作し、長いURLはスマートフォンで縦並びにする。

**この試作はテスト専用。** ビルドで運用Workerに含める処理・MCP工具・リソース登録はない。承認ボタン／キャンセルボタンは画面内の合成状態のみを更新する。実リンク、実権限、DB、外部通信、管理者認証にはアクセスしない。

実運用への転用では、保存された提案の限定情報（pending receipt、実行種別、変更前後の安全な表示、期限、状態）を返す契約を先に定める。転送先の秘密や個人情報はチャットに返さない。既存の本人認証済み管理Webを正規の承認・却下先とし、AppBridgeのopenLinkで開く。画面内の状態更新は既存 get_pending_action 等の読み取り専用操作に限る。単なるホスト内ボタンクリック、モデルからの工具呼出し、合成の表示を本人承認の証拠として扱わない。

検証コマンド（公式AppBridgeのローカル合成ホストのみ）：
```
pnpm --filter @shoug-link/mcp-worker exec node --test test/approval-preview.browser.mjs
```
環境変数 `SHOUG_ANALYTICS_SCREENSHOTS` を指定すると合成デモ画像を保存できる。

実ChatGPT内の対応、配備、実リンク変更は未実施。
