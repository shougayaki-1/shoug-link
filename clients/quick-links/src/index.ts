import { z } from 'zod';
import { AdminApiError, createAdminClient } from '@shoug-link/admin-sdk';
import { session, type Code, type TokenStore, type Transport } from './oauth.js';
import { origin, raycastRedirect, type Profile } from './profile.js';
import { readReport, reportFailure, type Report } from './report.js';
export type { Report } from './report.js';

export { browserCode, challenge, authorizationUrl, type TokenStore, type Token } from './oauth.js';
export { origin, type Profile } from './profile.js';

import { failed, isDestination, notConfigured, slugPattern, uncertainCreate } from './input.js';
import { primaryTerm } from './search.js';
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
  z.strictObject({
    kind: z.literal('primary'), shortUrl:z.string().max(326),
    favorite:z.boolean().optional(), cursor:z.string().min(1).max(140).optional(),
  }),
]);

export type Action = z.input<typeof message>;
export type Item = {
  shortUrl:string; title:string; site:string; id:string; favorite:boolean;
  startsAt?:number; expiresAt?:number; periodUnknown?:true;
};
export type Reply =
  | { kind: 'status'; connected: boolean; warning?: string }
  | { kind: 'created'; shortUrl: string }
  | { kind: 'list'; items: Item[]; cursor: string | null }
  | { kind: 'error'; error: string; uncertain?: true; rejected?: true };

function error(text: string): Reply { return {kind:'error', error:text}; }
function matchesRevision(link: {id:string; revision:number; etag:string}) {
  return link.etag === '"sl-' + link.id + '-v' + link.revision + '"';
}
function failure(e: unknown, creating: boolean): Reply {
  if (e instanceof AdminApiError) {
    const f = e.failure;
    // A bare HTTP status (proxy response, unreadable body, etc.) is not a
    // receipt from the Admin API. Only mark its structured refusals.
    const refusal = (text:string):Reply => creating && f.kind === 'problem'
      ? {kind:'error',error:text,rejected:true} : error(text);
    if (f.kind === 'authentication')
      return error('認証が必要です。ログアウトして再接続してください。');
    if ('status' in f) {
      if (f.status === 401) return refusal('認証が必要です。ログアウトして再接続してください。');
      if (f.status === 403) return refusal('このクライアントに操作が許可されていません。');
      if (f.status === 409) return refusal('作成内容が競合しています。スラッグや作成済みのリンクを確認してください。');
      if (f.status === 429) return refusal('しばらく待ってから再度お試しください。');
      if ([400,413,415,422].includes(f.status)) return refusal('入力した内容を確認してください。');
    }
    if (f.kind === 'invalid-response' || f.kind === 'transport' || ('status' in f && f.status >= 500))
      return creating ? uncertainCreate : error('一覧を読み込めません。再試行してください。');
  }
  return error(failed);
}

/** Tokens stay in the trusted host. Serialize refresh and sign-out with writes. */
function client(p: Profile | null, store: TokenStore, authorize: () => Promise<Code>, send: Transport = fetch) {
  let tail = Promise.resolve();
  const auth = p && session(p,store,send);
  function sdk(current:NonNullable<typeof auth>, signal?:AbortSignal) {
    return createAdminClient({
      origin, ...current.credentials(),
      transport: request => {
        signal?.throwIfAborted();
        const timeout=AbortSignal.timeout(15000);
        return send(new Request(request,{signal:signal ? AbortSignal.any([signal,timeout]) : timeout}));
      },
    });
  }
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

    const api = sdk(auth);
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
    // The API only searches the slug, not the full public URL. Inspect one
    // bounded page here, never forward unrelated candidates to either view.
    const target = action.kind === 'primary' ? primaryTerm(action.shortUrl) : undefined;
    // The form normalizes pasted input. Messages must already be canonical.
    if (action.kind === 'primary' && target?.shortUrl !== action.shortUrl) return error('短縮URLを確認してください。');
    const q = action.kind === 'list' ? action.q?.trim() || undefined : target?.slug;
    const limit = target ? 200 : 10;
    const page = await api.listLinks({q, favorite:action.favorite, limit, status:'active', cursor:action.cursor});
    if (page.items.length > limit || new Set(page.items.map(row => row.id)).size !== page.items.length ||
        new Set(page.items.map(row => row.shortUrl)).size !== page.items.length ||
        page.items.some(row => row.status !== 'active' || !matchesRevision(row) ||
          row.startsAt && row.expiresAt && Date.parse(row.startsAt) >= Date.parse(row.expiresAt) ||
          action.favorite !== undefined && row.isFavorite !== action.favorite) ||
        page.nextCursor !== null && (!page.items.length || page.nextCursor.length > 140 ||
          !page.nextCursor || page.nextCursor === action.cursor)) return error(failed);
    const items = target ? page.items.filter(row => row.shortUrl === target.shortUrl) : page.items;
    return {kind:'list', cursor:target && items.length ? null : page.nextCursor, items:items.map(row => ({
      title:row.title.slice(0,512), id:row.id, shortUrl:row.shortUrl, site:new URL(row.destinationUrl).host,
      favorite:row.isFavorite === true,
      ...((row.startsAt === undefined || row.expiresAt === undefined) && {periodUnknown:true as const}),
      ...(row.startsAt && {startsAt:Date.parse(row.startsAt)}),
      ...(row.expiresAt && {expiresAt:Date.parse(row.expiresAt)}),
    }))};
  }
  function enqueue<T>(work:()=>Promise<T>) {
    const result = tail.then(work);
    tail = result.then(() => {},()=>{});
    return result;
  }
  function execute(input:Action):Promise<Reply> {
    return enqueue(()=>run(input)).catch(e=>failure(e,input?.kind==='create'));
  }
  function report({id,shortUrl}:Pick<Item,'id'|'shortUrl'>,signal:AbortSignal):Promise<Report> {
    const now=Date.now();
    return enqueue(async ()=>{
      if (!auth || p?.redirectUri!==raycastRedirect) return {kind:'error' as const,error:notConfigured};
      signal.throwIfAborted();
      const result=await readReport(sdk(auth,signal),id,shortUrl,now);
      // Sign Out can run in a separate Raycast host while this read is pending.
      if (result.kind==='report' && !await auth.present()) throw new AdminApiError({kind:'authentication'});
      signal.throwIfAborted();
      return result;
    }).catch(reportFailure);
  }
  return {execute,report};
}

// The browser's message dispatcher only receives the schema-checked function.
export function quickLinks(...args:Parameters<typeof client>) {
  return client(...args).execute;
}

export function raycastQuickLinks(...args:Parameters<typeof client>) {
  const {execute,report}=client(...args);
  return Object.assign(execute,{report});
}
