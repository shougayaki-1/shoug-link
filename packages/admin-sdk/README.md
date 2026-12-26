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

## 変更履歴と比較（#10）

`listLinkVersions(id, { limit, cursor })` は新しい版から順にメタデータだけを返します。続きは同じリンクの `nextCursor` を渡してください。比較する版の設定は個別に読み込みます。

```ts
import { compareLinkVersions } from '@shoug-link/admin-sdk';

const [before, after] = await Promise.all([
  api.getLinkVersion(id, previousVersion),
  api.getLinkVersion(id, selectedVersion),
]);
const changes = compareLinkVersions(before, after);
```

比較は引数の順に `{ field, before, after }` を返し、値が同じ項目を省きます。別のリンクの版同士は拒否します。比較対象は宛先、タイトル、説明、状態、ドメイン ID、slug、お気に入り、期間、記録済みのフォルダ ID とタグ集合です。パスワード、消費回数、分析値は比較しません。URL を含む差分は未信頼の機密データとして扱い、ログや永続キャッシュには保存しないでください。比較自体は読み取り専用です。論理削除の復元と任意の過去版への復元は別操作です。

合成署名と SQLite による往復試験で 4 版を 2 ページに分け、作成時と復元後の差分を検証します。詳細応答の版違い、別リンク、未知フィールド、説明の null と空文字、存在しない版は回帰試験の対象です。


## リンクの分類（#9）

`createLink` と `updateLink` の入力に `folderId` と `tagIds` を指定できます。編集時に指定を省くと元の値が残ります。フォルダを外す場合は `folderId: null`、タグをすべて外す場合は `tagIds: []` とします。

`replaceLinkTags(id, tagIds, write)` はタグだけを全件置き換えます。既存のタグIDを重複なしで最大50件指定できます。再送時は元の `write` を保ち、意図を変更する場合は最新のETagと新しい冪等キーを使ってください。

## 検証済みドメインと別名（#16）

`listDomains({limit,cursor})` は利用可能なドメインを返します。`listLinkAliases(id,{limit,cursor})` はそのリンクの未削除の別名と、親リンクの版を示す `etag` を返します。どちらも引数のページ指定は任意です。

| 操作 | SDK |
| --- | --- |
| 別名の予約 | `createLinkAlias(id,{domainId,slug},write)` |
| 停止・再開 | `updateLinkAlias(id,aliasId,{enabled},write)` |
| 別名の永久停止 | `deleteLinkAlias(id,aliasId,write)` |

成功時は `{linkId, revision, alias, etag}` が返ります。親リンクの設定編集と別名の変更は版を共有します。次の変更には更新後の `etag` を使ってください。削除後もそのドメインで同じ短縮名は再利用できません。

### 分類の編集・削除

`getFolder(id)` または `getTag(id)` で個別の設定と `etag` を読み、`updateFolder(id, {name, parentId}, write)`、`updateTag(id, {name, color}, write)` に変更した項目だけを渡す。削除は `deleteFolder(id, write)` または `deleteTag(id, write)`。write は `{ifMatch: item.etag, idempotencyKey}`。結果は `{id}`。同じ操作の再送だけ同じキーと版を使い、412 では内容を再取得する。

## 条件別転送（#17、既定無効）

`getLinkRules(id)` は現在のデフォルト転送先と優先順の候補、親リンクの `etag` を返します。
`evaluateLinkRules(id, {rules, context}, etag)` で未保存の案を検証し、`replaceLinkRules(id, {rules}, {ifMatch:etag, idempotencyKey})` で全件置換します。既存の候補は ID を保持し、新規候補だけ ID を省略します。空配列で全件解除します。転送先は必ずリンク本体にも必要です。

```ts
const { etag } = await client.getLinkRules(id);
const rules: DraftRule[] = [{
  name: '週末の日本語ページ', enabled: true,
  destinationUrl: 'https://example.com/weekend',
  conditions: { version: 1, operator: 'AND', conditions: [
    { field: 'weekday', operator: 'in', value: [0, 6] },
    { field: 'language', operator: 'equals', value: 'ja' },
  ] },
}];
const preview = await client.evaluateLinkRules(id, {
  rules, context: { instant: '2026-12-26T00:00:00.000Z', language: 'ja', bucket: 0 },
}, etag);
```

判定結果の `index` は先頭が 0、デフォルトは null です。対象は転送先の選択です。公開期間・利用制限などの許可条件は実際のアクセス時に別途検査されます。書き込み結果が不明な場合は、同じ入力、ETag と冪等キーで再試行してください。
