import { z } from 'zod';
import { AdminApiError, createAdminClient } from '@shoug-link/admin-sdk';
import { session, type Code, type TokenStore, type Transport } from './oauth.js';
import { origin, type Profile } from './profile.js';

export { browserCode, challenge, authorizationUrl, type TokenStore, type Token } from './oauth.js';
export { origin, type Profile } from './profile.js';

import { failed, isDestination, notConfigured, slugPattern, uncertainCreate } from './input.js';
export { createProblem, createRequest, expiredCreate, failed, isDestination, notConfigured, uncertainCreate } from './input.js';

const message = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('status') }),
  z.strictObject({ kind: z.literal('login') }),
  z.strictObject({ kind: z.literal('logout') }),
  z.strictObject({
    kind: z.literal('create'), destinationUrl: z.string().refine(isDestination),
    slug: z.string().regex(slugPattern).optional(),
    title: z.string().max(512).optional(),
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
  | { kind: 'error'; error: string; uncertain?: true };

function error(text: string): Reply { return {kind:'error', error:text}; }
function matchesRevision(link: {id:string; revision:number; etag:string}) {
  return link.etag === '"sl-' + link.id + '-v' + link.revision + '"';
}
function failure(e: unknown, creating: boolean): Reply {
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
    if (f.kind === 'invalid-response' || f.kind === 'transport' || ('status' in f && f.status >= 500))
      return creating ? uncertainCreate : error('一覧を読み込めません。再試行してください。');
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
    if (!parsed.success) return error('URL、名前、スラッグ、検索条件を確認してください。');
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
      const link = await api.createLink({destinationUrl:action.destinationUrl, slug:action.slug, title:action.title}, action.key);
      if (link.status !== 'active' || link.revision !== 1 || !matchesRevision(link) ||
          link.destinationUrl !== new URL(action.destinationUrl).href ||
          (action.slug ? link.slug !== action.slug.toLowerCase() : !/^[a-z0-9]{6}$/.test(link.slug)) ||
          link.folderId != null || link.tagIds?.length) {
        return uncertainCreate;
      }
      return {kind:'created', shortUrl:link.shortUrl};
    }
    const page = await api.listLinks({
      q:action.q?.trim() || undefined, favorite:action.favorite, limit:10, status:'active', cursor:action.cursor,
    });
    if (page.items.length > 10 || new Set(page.items.map(row => row.id)).size !== page.items.length ||
        page.items.some(row => row.status !== 'active' || !matchesRevision(row) ||
          action.favorite !== undefined && row.isFavorite !== action.favorite) ||
        page.nextCursor !== null && (!page.items.length || page.nextCursor.length > 140 ||
          !page.nextCursor || page.nextCursor === action.cursor)) return error(failed);
    return {kind:'list', cursor:page.nextCursor, items:page.items.map(row => ({
      title:row.title.slice(0,512), id:row.id, shortUrl:row.shortUrl, site:new URL(row.destinationUrl).host,
    }))};
  }
  return (input: Action): Promise<Reply> => {
    const result = tail.then(() => run(input)).catch(e => failure(e, input?.kind === 'create'));
    tail = result.then(() => {});
    return result;
  };
}
