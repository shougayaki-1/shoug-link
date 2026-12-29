import type { Action, Reply } from './index.js';

export function isDestination(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\/[^/?#]/i.test(value) ||
      /^https?:\/\/[^/?#]*@/i.test(value) || /[\u0000-\u0020\u007f\\]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && url.href.length <= 4096;
}

export const slugPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
export function createProblem(url: string, slug: string, title: string) {
  if (!isDestination(url.trim())) return '認証情報を含まない HTTP または HTTPS のURLを4096文字以内で入力してください。';
  if (slug.trim() && !slugPattern.test(slug.trim())) return 'スラッグは英数字で始め、英数字・ハイフン・下線の64文字以内にしてください。';
  if (title.trim().length > 512) return '名前は512文字以内で入力してください。';
  return '';
}

export const notConfigured = '接続設定がありません。承認済みの検証版が必要です。';
export const failed = '処理を完了できませんでした。接続と認証を確認してください。';
export const uncertainCreate = {
  kind:'error', uncertain:true,
  error:'作成結果を確認できません。最近のリンクを確認し、未作成ならこの画面で再試行してください。',
} as const;
export const expiredCreate = '再試行できる時間を過ぎました。作成済みか一覧で確認してください。';

export type SearchQuery = { query: string; favorites: boolean; trail: readonly string[] };
export type SearchResult = Extract<Reply,{kind:'list'|'error'}>;

/** Keep cursors local to the current query. A previous page only needs its cursor, never a row cache. */
export async function readPage(execute: (action: Action) => Promise<Reply>, {query,favorites,trail}: SearchQuery): Promise<SearchResult> {
  if (query.length > 256) return {kind:'error',error:'検索語は256文字以内で入力してください。'};
  const response = await execute({kind:'list',q:query,favorite:favorites || undefined,cursor:trail.at(-1)});
  if (response.kind === 'error') return response;
  if (response.kind === 'list' && (!response.cursor || !trail.includes(response.cursor))) return response;
  return {kind:'error',error:'続きのページを確認できません。最初から検索してください。'};
}

type Intent = Extract<Action, {kind:'create'}>;
type Failure = Extract<Reply,{kind:'error'}>;

// Match Core's identity for retries, but send exactly the first request again.
function identity(url: string, slug?: string, title?: string) {
  return JSON.stringify([URL.canParse(url) ? new URL(url).href : url, slug?.trim().toLowerCase() || '', title?.trim() || '']);
}

/** Keep uncertain writes in memory for the lifetime of this form, even when editing another URL. */
export function createRequest() {
  const pending = new Map<string,{ intent: Intent; startedAt: number; uncertain: boolean }>();
  return {
    begin(url: string, slug: string, title = ''): Intent | null {
      const destinationUrl = url.trim();
      const name = title.trim() || undefined;
      const code = slug.trim() || undefined;
      const id = identity(destinationUrl,code,name);
      const previous = pending.get(id);
      if (previous) {
        // As on Web, keep an hour's margin before Core's 24-hour receipt expires.
        const age = Date.now() - previous.startedAt;
        return age >= 0 && age < 23 * 60 * 60 * 1000 ? previous.intent : null;
      }
      const intent = {kind:'create' as const, destinationUrl, slug:code, title:name, key:crypto.randomUUID()};
      pending.set(id,{intent,startedAt:Date.now(),uncertain:false});
      return intent;
    },
    reject(intent: Intent, response: Reply): Failure {
      const failure = response.kind === 'error' ? response : uncertainCreate;
      const attempt = pending.get(identity(intent.destinationUrl,intent.slug,intent.title));
      if (attempt?.intent.key !== intent.key) return failure;
      // A later rejection cannot settle an earlier lost response.
      if (failure.uncertain) attempt.uncertain = true;
      else if (attempt.uncertain) return {...failure,uncertain:true,error:failure.error + ' 最初の作成結果は未確認です。'};
      return failure;
    },
    retry(url: string, slug: string, title: string) {
      if (!pending.size || createProblem(url,slug,title)) return;
      if (pending.get(identity(url.trim(),slug,title))?.uncertain) return uncertainCreate;
    },
    complete(intent: Intent) {
      const id = identity(intent.destinationUrl,intent.slug,intent.title);
      if (pending.get(id)?.intent.key === intent.key) pending.delete(id);
    },
  };
}
