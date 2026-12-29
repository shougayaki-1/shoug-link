import { isPublicShortUrl } from '@shoug-link/admin-contract/links';
import type { Action, Item, Reply } from './index.js';

export type SearchQuery = { query:string; favorites:boolean; trail:readonly string[]; primary?:boolean };
export type SearchResult = Extract<Reply,{kind:'list'|'error'}>;

export function primaryTerm(value:string) {
  const shortUrl = value.trim();
  if (shortUrl.length > 326 || !shortUrl.startsWith('https://')) return;
  const slug = shortUrl.slice(shortUrl.lastIndexOf('/') + 1);
  if (isPublicShortUrl({shortUrl,slug})) return {shortUrl,slug};
}

/** Keep cursors local to the current query. A previous page only needs its cursor, never a row cache. */
export async function readPage(execute:(action:Action)=>Promise<Reply>,
  {query,favorites,trail,primary}: SearchQuery):Promise<SearchResult> {
  const target = primary ? primaryTerm(query) : undefined;
  if (primary && !target) return {kind:'error',error:'短縮URLを確認してください。'};
  if (!target && query.length > 256) return {kind:'error',error:'検索語は256文字以内で入力してください。'};
  const options = {favorite:favorites || undefined,cursor:trail.at(-1)};
  const response = await execute(target ? {kind:'primary',shortUrl:target.shortUrl,...options}
    : {kind:'list',q:query,...options});
  if (response.kind === 'error') return response;
  if (response.kind === 'list' && (!response.cursor || !trail.includes(response.cursor))) return response;
  return {kind:'error',error:'続きのページを確認できません。最初から検索してください。'};
}

// "active" does not imply that the link's scheduled period includes now.
export function period(item:Item, now=Date.now()) {
  if (item.expiresAt !== undefined && now >= item.expiresAt) return 'expired';
  if (item.startsAt !== undefined && now < item.startsAt) return 'scheduled';
  return 'current';
}

export function periodLabel(item:Item, now=Date.now()) {
  const state = period(item,now);
  if (state === 'expired') return '期限切れ';
  if (state === 'scheduled' && item.startsAt !== undefined)
    return '開始前 ・ ' + new Date(item.startsAt).toLocaleString('ja-JP') + ' から';
  if (item.periodUnknown) return '公開期間を確認できません';
  if (item.expiresAt !== undefined) return '期限 ・ ' + new Date(item.expiresAt).toLocaleString('ja-JP') + ' まで';
  return '';
}

/** Repaint only on a start or end boundary. A long timeout must fit a signed 32-bit delay. */
export function watchPeriods(items:Item[], repaint:()=>void) {
  let timer:ReturnType<typeof setTimeout> | undefined;
  function arm() {
    const now = Date.now();
    const boundary = Math.min(...items.flatMap(item=>[item.startsAt,item.expiresAt])
      .filter((time):time is number=>time !== undefined && time > now));
    if (Number.isFinite(boundary)) timer=setTimeout(()=>{
      repaint();
      arm();
    },Math.min(boundary-now,2_147_483_647));
  }
  arm();
  return ()=>clearTimeout(timer);
}
