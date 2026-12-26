# 外部クライアント用 SDK（#6）

CLI 等の信頼済み設定から、正規化済みの HTTPS オリジン（末尾のスラッシュなし）と本人専用のアクセストークン取得関数を渡します。短縮対象や外部入力からオリジンを決めないでください。Access が受け付ける Bearer トークンだけを送り、Worker 用の署名済み JWT は生成しません。内部 Web の Cookie 認証、Service Token、MCP には使いません。

```ts
import { createAdminClient } from '@shoug-link/admin-sdk';

const api = createAdminClient({ origin: 'https://admin.test', accessToken: readCurrentToken });
const key = crypto.randomUUID();
const created = await api.createLink({ destinationUrl: 'https://example.test/' }, key);
const current = await api.getLink(created.id);
const paused = await api.updateLink(current.id, { status: 'paused' }, {
  ifMatch: current.etag, idempotencyKey: crypto.randomUUID(),
});
```

- 同じ操作の再試行には同じ入力・キー・ETag を使います。書き込みのキーは呼び出し元が管理します。412 では再読込と意図の確認が必要です。削除・復元は `deleteLink(id, write)` / `restoreLink(id, write)` に更新と同じ形の条件を渡します。
- `listLinks({ q, limit, cursor, domainId, status })` は 1 ページだけ返します。続きは同じ条件に `nextCursor` を渡します。ゴミ箱は `status: 'deleted'` です。
- 任意の `refresh` は同じ主体のトークンを安全に置き換える関数です。クライアントは主体ごとに 1 つを共有し、ログアウト・主体変更時には破棄してください。401 時だけ並行要求間で更新を共有し、一度だけ再送します。通信障害や 403 は自動再送しません。プロセス間の更新制御・PKCE・OS 資格情報保管は #22 の担当です。
- `AdminApiError.failure` から種別を参照できます。Problem Details の各フィールドは未信頼です。生の URL、トークン、本文はログに出さないでください。成功本文は最大 16 MiB、Problem Details は 64 KiB です。Access の HTML は読み取らず HTTP ステータスを保持します。
- 通常は組み込み fetch を使用します。テスト用の `transport` は認証情報を受け取るため、信頼できる実装だけを渡してください。[RequestInit](https://developer.mozilla.org/en-US/docs/Web/API/RequestInit) の redirect、credentials、cache で転送・Cookie・キャッシュを抑止します。

## ローカル検証

Node 24.12.0 / pnpm 10.34.10 の `pnpm check`。合成鍵の署名を検証する Hono とインメモリー SQLite で作成・再送・取得・更新・検索・古い版の拒否・削除・復元を確認。SDK 単体では認証更新の共有・失敗、異常応答、入力拒否も確認します。実 Access、OAuth 更新、リモート D1 は未検証で、公開ルートは有効にしません。
