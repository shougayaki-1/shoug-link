import { z } from 'zod';
import { AdminApiError, createAdminClient } from '@shoug-link/admin-sdk';
import { session, type Code, type TokenStore, type Transport } from './oauth.js';
import { origin, type Profile } from './profile.js';

export { browserCode, challenge, authorizationUrl, type TokenStore, type Token } from './oauth.js';
export { origin, type Profile } from './profile.js';

import { failed, isDestination, notConfigured } from './input.js';
export { createRequest, failed, isDestination, notConfigured } from './input.js';

const message = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('status') }),
  z.strictObject({ kind: z.literal('login') }),
  z.strictObject({ kind: z.literal('logout') }),
  z.strictObject({
    kind: z.literal('create'), destinationUrl: z.string().refine(isDestination),
    slug: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i).optional(),
    key: z.uuidv4(),
  }),
  z.strictObject({
    kind: z.literal('list'), q: z.string().max(256).regex(/^[^\u0000-\u001f\u007f]*$/).optional(),
    favorite: z.boolean().optional(), cursor: z.string().min(1).max(140).optional(),
  }),
]);

export type Action = z.input<typeof message>;
export type Item = { shortUrl: string; title: string; site: string; id: string };
export type Reply =
  | { kind: 'status'; connected: boolean; warning?: string }
  | { kind: 'created'; shortUrl: string }
  | { kind: 'list'; items: Item[]; cursor: string | null }
  | { kind: 'error'; error: string };

function error(text: string): Reply { return {kind:'error', error:text}; }
function failure(e: unknown) {
  if (e instanceof AdminApiError) {
    const f = e.failure;
    if (f.kind === 'authentication' || ('status' in f && f.status === 401))
      return error('認証が必要です。ログアウトして再接続してください。');
    if ('status' in f) {
      if (f.status === 403) return error('このクライアントに操作が許可されていません。');
      if (f.status === 409) return error('作成内容が競合しています。スラッグや作成済みのリンクを確認してください。');
      if (f.status === 429) return error('しばらく待ってから再度お試しください。');
      if (f.status === 422 || f.status === 400) return error('入力した内容を確認してください。');
    }
    if (f.kind === 'invalid-response' || f.kind === 'transport')
      return error('結果を確認できません。作成済みか一覧を確認してから再試行してください。');
  }
  return error(failed);
}

/** Tokens stay in the trusted host. Serialize refresh and sign-out with writes. */
export function quickLinks(p: Profile | null, store: TokenStore, authorize: () => Promise<Code>, send: Transport = fetch) {
  let tail = Promise.resolve();
  const auth = p && session(p,store,send);
  async function run(input: unknown): Promise<Reply> {
    if (!auth) return error(notConfigured);
    const parsed = message.safeParse(input);
    if (!parsed.success) return error('URL、スラッグ、検索条件を確認してください。');
    const action = parsed.data;
    if (action.kind === 'status') return {kind:'status', connected:await auth.present()};
    if (action.kind === 'login') {
      await auth.login(authorize);
      return {kind:'status', connected:true};
    }
    if (action.kind === 'logout') {
      const revoked = await auth.logout();
      return {kind:'status', connected:false, warning:revoked ? undefined : '端末から削除しました。サーバーでの失効は未確認です。'};
    }

    const api = createAdminClient({
      origin, ...auth.credentials(),
      transport: request => send(new Request(request,{signal:AbortSignal.timeout(15000)})),
    });
    if (action.kind === 'create') {
      const link = await api.createLink({destinationUrl:action.destinationUrl, slug:action.slug}, action.key);
      return {kind:'created', shortUrl:link.shortUrl};
    }
    const page = await api.listLinks({
      q:action.q?.trim() || undefined, favorite:action.favorite, limit:10, status:'active', cursor:action.cursor,
    });
    if (page.items.length > 10 || page.items.some(row=>row.status !== 'active') ||
        page.nextCursor !== null && (!page.items.length || page.nextCursor.length > 140 ||
          !page.nextCursor || page.nextCursor === action.cursor)) return error(failed);
    return {kind:'list', cursor:page.nextCursor, items:page.items.map(row => ({
      title:row.title.slice(0,512), id:row.id, shortUrl:row.shortUrl, site:new URL(row.destinationUrl).host,
    }))};
  }
  return (input: Action): Promise<Reply> => {
    const result = tail.then(() => run(input)).catch(failure);
    tail = result.then(() => {});
    return result;
  };
}
