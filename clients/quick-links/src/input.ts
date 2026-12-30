import type { Action, Reply } from './index.js';
export { period, periodLabel, primaryTerm, readPage, watchPeriods, type SearchQuery, type SearchResult } from './search.js';

export function isDestination(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\/[^/?#]/i.test(value) ||
      /^https?:\/\/[^/?#]*@/i.test(value) || /[\u0000-\u0020\u007f\\]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && url.href.length <= 4096;
}

export const slugPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
type FieldProblem = {field:keyof CreateFields; message:string};
export function createFieldProblem(url:string, slug:string, title:string):FieldProblem | undefined {
  if (!isDestination(url.trim())) return {field:'url',message:'認証情報を含まない HTTP または HTTPS のURLを4096文字以内で入力してください。'};
  if (slug.trim() && !slugPattern.test(slug.trim())) return {field:'slug',message:'スラッグは英数字で始め、英数字・ハイフン・下線の64文字以内にしてください。'};
  if (title.trim().length > 512) return {field:'title',message:'名前は512文字以内で入力してください。'};
}

// Show the review cue next to the editable URL, without echoing its path or query.
// The submitted URL itself is not modified.
export function destinationHost(value:string) {
  const url=value.trim();
  return isDestination(url) ? new URL(url).host : undefined;
}
export function createProblem(url: string, slug: string, title: string) {
  return createFieldProblem(url,slug,title)?.message ?? '';
}

export const notConfigured = '接続設定がありません。承認済みの検証版が必要です。';
export const failed = '処理を完了できませんでした。接続と認証を確認してください。';
export const uncertainCreate = {
  kind:'error', uncertain:true,
  error:'作成結果を確認できません。最近のリンクを確認し、未作成ならこの画面で再試行してください。',
} as const;
export const expiredCreate = '再試行できる時間を過ぎました。作成済みか一覧で確認してください。';
export type CreateIssue = Extract<Reply,{kind:'error'}> & { expired?:true };
export const expiredRequest = {kind:'error',error:expiredCreate,uncertain:true,expired:true} as const;

type Intent = Extract<Action, {kind:'create'}>;
type Attempt = { id:number; intent: Intent; startedAt: number; elapsedAt: number; uncertain: boolean; expired?:boolean };
export type CreateFields = { url:string; slug:string; title:string };
export type ResumeOption = { id:number; label:string };

function expired(attempt: Attempt) {
  // Once a clock rollback or the 23-hour cutoff is observed the original
  // request cannot be retried, even after a clock correction.
  const ages = [Date.now() - attempt.startedAt, performance.now() - attempt.elapsedAt];
  if (!ages.every(age => age >= 0 && age < 23 * 60 * 60 * 1000)) attempt.expired = true;
  return attempt.expired;
}

// Match Core's identity for retries, but send exactly the first request again.
function identity(url: string, slug?: string, title?: string) {
  return JSON.stringify([URL.canParse(url) ? new URL(url).href : url, slug?.trim().toLowerCase() || '', title?.trim() || '']);
}

function fieldsId({url,slug,title}:CreateFields) {
  if (!createProblem(url,slug,title)) return identity(url.trim(),slug,title);
}

function sameDraft(a:CreateFields,b:CreateFields) {
  return a.url===b.url && a.slug===b.slug && a.title===b.title;
}

// Menu text must not include the idempotency key or a destination path/query.
function option(id:number, state:string, {url,slug,title}:CreateFields):ResumeOption {
  const host = isDestination(url.trim()) ? new URL(url.trim()).host : '';
  const code = slug.trim() ? '/' + slug.trim().slice(0,64) : '自動生成';
  const name = [...(title.trim().slice(0,512) || '名前なし')];
  const preview = name.length<=36 ? name.join('') : name.slice(0,16).join('') + '…' + name.slice(-12).join('');
  return {id,label:[state+' '+id,code,preview,host].filter(Boolean).join(' · ')};
}

function fields({destinationUrl:url,slug='',title=''}:Intent):CreateFields {
  return {url,slug,title};
}

/** Keep uncertain writes in memory for the lifetime of this form, even when editing another URL. */
export function createRequest() {
  const pending = new Map<string,Attempt>();
  // Only remember an unsent draft when the user explicitly switches away.
  const drafts = new Map<number,CreateFields>();
  let sequence = 0;
  return {
    begin(url: string, slug: string, title = ''): Intent | null {
      const destinationUrl = url.trim();
      const name = title.trim() || undefined;
      const code = slug.trim() || undefined;
      const id = identity(destinationUrl,code,name);
      const previous = pending.get(id);
      if (previous) return expired(previous) ? null : previous.intent;
      const intent = {kind:'create' as const, destinationUrl, slug:code, title:name, key:crypto.randomUUID()};
      for (const [number,draft] of drafts) if (fieldsId(draft) === id) drafts.delete(number);
      pending.set(id,{id:++sequence,intent,startedAt:Date.now(),elapsedAt:performance.now(),uncertain:false});
      return intent;
    },
    reject(intent: Intent, response: Reply): CreateIssue {
      const failure:CreateIssue = response.kind === 'error' ? response : uncertainCreate;
      const id = identity(intent.destinationUrl,intent.slug,intent.title);
      const attempt = pending.get(id);
      if (attempt?.intent.key !== intent.key) return failure;
      // A later rejection cannot settle an earlier lost response.
      if (failure.rejected && !failure.uncertain && !attempt.uncertain) {
        pending.delete(id);
        return failure;
      }
      attempt.uncertain = true;
      if (expired(attempt)) return expiredRequest;
      if (failure.uncertain) return failure;
      return {kind:'error',uncertain:true,error:failure.error + ' 最初の作成結果は未確認です。'};
    },
    options(current?:CreateFields):ResumeOption[] {
      const selected = current && fieldsId(current);
      const items:ResumeOption[] = [];
      for (const [key,attempt] of pending) {
        if (!attempt.uncertain || key === selected) continue;
        items.push(option(attempt.id,expired(attempt) ? '未確認・再試行期限切れ' : '未確認',fields(attempt.intent)));
      }
      for (const [id,draft] of drafts) {
        if (!current || !sameDraft(current,draft)) items.push(option(id,'下書き',draft));
      }
      return items;
    },
    restore(id:number, current?:CreateFields):CreateFields | undefined {
      const attempt = [...pending.values()].find(item=>item.id === id && item.uncertain);
      const next = attempt ? fields(attempt.intent) : drafts.get(id);
      if (!next) return;
      drafts.delete(id);
      if (current && (current.url || current.slug || current.title) && !pending.has(fieldsId(current) ?? '') &&
          ![...drafts.values(),next].some(d=>sameDraft(current,d))) {
        drafts.set(++sequence,{...current});
      }
      return next;
    },
    retry(url: string, slug: string, title: string): CreateIssue | undefined {
      if (!pending.size || createProblem(url,slug,title)) return;
      const attempt = pending.get(identity(url.trim(),slug,title));
      if (attempt && expired(attempt)) return expiredRequest;
      if (attempt?.uncertain) return uncertainCreate;
    },
    complete(intent: Intent) {
      const id = identity(intent.destinationUrl,intent.slug,intent.title);
      if (pending.get(id)?.intent.key === intent.key) pending.delete(id);
    },
  };
}
