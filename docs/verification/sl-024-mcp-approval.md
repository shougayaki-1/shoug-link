# SL-024 MCP通常管理と本人承認

2027-01-01の本人決定により、通常編集・公開期間・停止/再開、論理ごみ箱移動/復元をMCPから提案可能にする。以前L3としたごみ箱操作はL2へ変更。完全削除、履歴版復元、パスワード、転送条件の編集、利用上限、外部サービス設定は対象外。既存転送ルールの本番フラグは変更しない。

- 既存9ツール・先行16ツールのOAuth権限は変更しない。本人の2027-01-01追加判断：名前・お気に入り・フォルダ/タグ分類だけを直接更新できる厳密な新tool `update_link_metadata` と新scope `mcp:metadata` を追加。両Worker `MCP_METADATA_ENABLED` が有効、現在のlinks:read+links:updateが必須で、Core CAS・冪等・監査・履歴を再利用。公開転送先・期間・停止/再開・ごみ箱移動/復元のWeb本人承認は維持。既存grantは昇格せず、full grantは20ツール（既存16・metadata直接1・分析UI1・承認preview/UIのread-only2）。先行16のOAuth grantはmetadata操作を取得せず、read-only表示のみ追加の19ツール。新規DB変更不要。新たな明示scope `mcp:propose` と `mcp:analytics` は公式Provider `/mcp` resourceにだけ許可し、別のnative resourceのscopeは従来どおり。両境界の専用flags (`MCP_APPROVALS_ENABLED`, `MCP_ANALYTICS_ENABLED`) と現在DB権限を検査する。
- 管理ツール `get_link_settings`, `list_trash`, `propose_link_change`, `get_pending_action`。現在のrevision、フォルダID・タグID、状態・期間、転送先hostnameだけを返す。private URL/query/説明は返さない。提案は本人の依頼に対し1件、厳密なスキーマ、revisionと安定した冪等キーが必要。返すのは承認URL・状態、AIからの承認/直接mutationは禁止。
- Web承認URL `/approvals/:id` は既存の本人限定Web、Cookie/Access、same-origin CSRFで保護し、変更前後・影響・期限と2つの操作（承認・却下）を表示。表示上の値の一致で差を落とさず、分類ID/秒・ミリ秒を含める。別の承認者管理、通知、外部サービス、ユーザー追加はない。通常のWeb編集は以前の契約を維持する。
- `0017_mcp_pending_actions.sql` は追加のみ、既存履歴/URL/分析/権限を変更しない。pendingのactor/issuer/subject/resource、対象・種別・revision、正規化したpayload・intent hash、10分の期限を固定。Webの現在権限・対象revision検査のもと既存Coreの更新/論理削除/復元CAS・version/audit/outbox・冪等receiptに単一D1 batchで承認消費を加える。最後のreceipt fenceにより消費失敗時は業務mutationもrollback。別の提案、変更済み、期限切れ、却下済み、使用済みは新規執行不可。既存短縮URLの予約は保持。結果不明時は同じIDの状態を読み、勝手に別操作を再実行しない。terminal payloadは消去する（期限切れも次の承認/提案時に清理）。
- 分析ツール `get_analytics_overview`, `get_link_analytics`, `get_top_links` は既存集計・閉じた出力契約を利用し、JST日単位最大90日、上位最大20。unknown/null/partial/sampled/capを保持する。生の訪問者・完全転送先・私的ノートを出さない。別D1の読み取り前後で同じowner/actor・期限と `analytics:read`（個別/ランキングは `links:read` も）を検査する。

## 配備の順序

正式環境のD1 native Time Travel確認、適用済みmigration不変・新0017のみ適用。既存Worker動作を維持したまま候補Admin/Web（`VITE_WEB_API_ENABLED`, `VITE_ANALYTICS_ENABLED`, `VITE_MCP_APPROVALS_ENABLED`）・MCPを準備。新flagsは両Workerで一致、候補の独立合成/ブラウザ/CIを通す。本人の新scope同意は1回（metadata追加を明示し、旧grantは維持）。Stageで明示提案→Web本人承認→同一合成リンクの再読・転送/停止/復元と集計、既存grant9工具・既存iOSを確認。新scope無しで既存grantを昇格させない。実owner権限の不足は別途明示承認が必要。実本番の変更・業務リンク取得は別承認の範囲。

異常時は新flagsだけをOFF、既存MCP/Native/Webを維持。アプリ版切戻し時もD1 migration/承認履歴を巻き戻さず、既存予約・版・監査を削除しない。

## ローカル受入実測

workspace型・build・回帰441/441。公式OAuth Provider＋隔離Miniflare＋同梱Web＋独立Core/Analytics D1の一貫試験で、新scope 16工具、旧grant 9/7工具、native既存scope、合成リンクの提案→Cookie/CSRF本人承認→編集/分類・拒否・期限/版競合・停止/ごみ箱/復元/再開・分析3工具、同時承認の一度だけ実行、pending消費抑止のバッチrollbackを確認。実ブラウザChromium/WebKitの1280/390幅で、承認前の無変更、exact差分、本人クリック、結果消失後の再読、却下を確認。原値ID/秒・ms差分とterminal再読の独立レビュー指摘を修正した。正式stage ownerの既存6権限・Core0016・native Time Travel bookmark取得可を限定集約/管理情報で照合（業務データ未取得、本番・stage変更なし）。

## 管理用ChatGPT接続（2027-01-01）
既存 `/mcp` のChatGPT接続は分析・検索専用の匿名静的schema 11件と既存OAuth scopeを維持する。管理操作は同じ公式OAuth Provider/KVに別の正規resource `/mcp/manage` を追加し、専用 `MCP_CHATGPT_MANAGEMENT_ENABLED` 両Workerフラグ（一致、未設定はOFF）で制御する。匿名は静的schemaのみ、tools/call/resources/read/resources/listは本人OAuth必須。ChatGPTは固定callback・PKCE S256、別resourceのgrantでread/create/propose/metadata/analytics/明示offline_accessの必要scopeのみ選択。旧grantは新resourceで利用できず、管理grantは旧 `/mcp` やnativeに流用できない。Admin RPCも独立に検証。提案行resourceは実grantのcanonical resourceへ固定、管理Webは設定から導出した二resourceのどちらかだけを扱い、保存済みresourceを一回消費する原子的承認の条件に使用する。

名前・お気に入り・既存フォルダ/タグassignの直接編集は別scope。転送先、公開期間、停止/再開、論理ゴミ箱移動/復元は本人Web承認。主URL/slug変更は現製品仕様で不可（予約identity不変）で、今回の範囲外。完全削除、パスワード、複雑転送ルールも対象外。チャットカードは正規Web承認への導線と状態読戻しに限り、カード面のクリック・MCP工具での直接承認は提供しない。

## 日常操作の到達性・不明結果の改善（#24 / #28 実用性）

既存ツール名・既存リクエスト・scope・件数上限を維持する。追加の読み取り専用入力/出力は次の通り。呼出先ごとの権限検査は従来通りで、cursor は権限を与えるものではない。

- `search_links` / `list_recent_links`：`cursor`、任意の `folderId`（null は未分類）、`tagIds`（指定タグすべて）、`favorite`、`status`。検索はタイトル/slug部分一致、正規の公開短縮URLはホスト＋slugの完全一致。転送先・私的メモは検索しない。
- `list_folders`：任意の名前 `query`、`parentId`（null はルート）、`cursor`。結果に `parentId` を追加。親から子へ辿れる。既存の名前順を維持。
- `list_tags`：任意の名前 `query` と `cursor`。
- `get_link_history`：同じリンクIDで `cursor`。過去版の概要を読むだけ。
- `list_trash`：任意の名前/slug/公開短縮URL `query` と `cursor`。古い削除済み対象の正確なID/版を既存の復元提案へ渡せる。
- `more: true` のページにだけ `nextCursor` を返す。同じツール・同じフィルターを指定し続ける。cursor は改変不可の識別子ではなく、固定の選択条件指紋と順序座標から構成する。フィルター変更/分類アンカー消失は対象を改めて検索する。件数上限20を引き上げず、必要な時だけ続きを取得。
- 一括発行は既存の独立した行の冪等性を再利用する。通信不明や途中拒否、結果形状不一致では未発行と断定しない。権限失効後に成功分を返さない境界は維持し、再接続・権限確認後も元の行/元のidempotencyKeyを使用する。別キーを発行して盲目的に再送しない。通常の成功/競合の結果は従来通り行順で返す。新しいDB・権限・本番設定は不要。

合成テスト：公式MCP SDKの呼出＋既存のインメモリーSQLite/Admin RPCで20件を超える分類・リンク検索（22件）、階層/正規URL/フィルター、同一条件cursor、旧履歴、古いごみ箱と正しい版の復元申請（未適用）を確認する。失効後の一括結果は開示せず、正当な権限の回復後に同じキーで既存発行と新規行を一度ずつ確認する。正式Web承認そのものの試験は従来の統合Provider試験を維持する。
