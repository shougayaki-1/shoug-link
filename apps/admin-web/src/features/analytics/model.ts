import { analyticsDimension, analyticsPeriod, analyticsReport, analyticsTopLinks,
  type AnalyticsDimension, type AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import { isPublicShortUrl, link, linkId } from '@shoug-link/admin-contract/links';
import { internalList } from '../links/internal-list.ts';

export const labels: Record<AnalyticsDimension,string> = {
  country:'国',region:'地域',device:'端末',os:'OS',browser:'ブラウザー',referrer:'参照元',
  domain:'短縮ドメインID',publicUrl:'公開URLのID',rule:'ルールID',revision:'転送時の版',bot:'ボット判定',
};
export const statusLabels = {complete:'集計済み',partial:'一部のみ',missing:'欠測',unrecorded:'未集計'};
export type Filters = {
  from:string; through:string; dimension:AnalyticsDimension; hourly:boolean; compare:boolean;
};
export type Row = AnalyticsReport['daily'][number];
const DAY=86_400_000;
const JST=9*3_600_000;

export function japanDate(delta=0,now=Date.now()) {
  return new Date(now+delta*DAY+JST).toISOString().slice(0,10);
}
function days({from,through}:Filters) {
  return 1+(Date.parse(through)-Date.parse(from))/DAY;
}
export function preceding(filters:Filters):Filters {
  const end=Date.parse(filters.from);
  return {...filters,from:new Date(end-days(filters)*DAY).toISOString().slice(0,10),
    through:new Date(end-DAY).toISOString().slice(0,10),hourly:false,compare:false};
}

export function invalidPeriod(filters:Filters) {
  const {from,through,hourly,compare}=filters;
  if (!analyticsPeriod.safeParse({from,through}).success || through<from || from<'1970-01-02')
    return '開始日と終了日を日付順に指定してください。';
  if (through>japanDate()) return '今日までの期間を指定してください。';
  if (days(filters)>366) return '一度に表示できる期間は366日間までです。';
  if (hourly && from<japanDate(-89)) return '時間別に表示できるのは、今日を含めた直近90日間です。';
  if (compare && preceding(filters).from<'1970-01-02') return '比較対象の期間が古すぎます。';
  return '';
}

export function readFilters(search:string):Filters {
  const params=new URLSearchParams(search);
  return {
    from:params.get('from') ?? japanDate(-7),
    through:params.get('through') ?? japanDate(-1),
    dimension:analyticsDimension.safeParse(params.get('dimension')).data ?? 'country',
    hourly:params.get('hourly')==='true',compare:params.get('compare')==='true',
  };
}
export function query(filters:Filters) {
  const {from,through,dimension,hourly,compare}=filters;
  return '?'+new URLSearchParams({from,through,dimension,...(hourly && {hourly:'true'}),...(compare && {compare:'true'})});
}

async function read(path:string,params:URLSearchParams|null,signal:AbortSignal) {
  const response=await fetch('/internal/api/'+path+(params ? '?'+params : ''),{
    headers:{'X-Shoug-Web':'1'}, credentials:'same-origin', mode:'same-origin', redirect:'error',
    referrerPolicy:'no-referrer', cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
  });
  if (response.status!==200 || response.headers.get('content-type')?.split(';')[0]!=='application/json') {
    throw Object.assign(new Error('Analytics unavailable'),{status:response.status});
  }
  return response;
}

export type ReportLink = NonNullable<AnalyticsReport['link']>;
export type SearchLink = {id:string;shortUrl:string;title:string};
export type CheckAccess = (error:unknown)=>boolean;
export type SearchPage = {
  items: SearchLink[];
  nextCursor: string|null;
};
export type PagePosition = {nextCursor:string|null; items?:never};

// Rankings and individual reports only have an ID and slug. Never infer the
// host from the slug, another search result, or a default domain.
export async function loadShortUrl(target:ReportLink, signal:AbortSignal) {
  const response=await read('links/'+linkId.parse(target.id),null,signal);
  const row=link.parse(await response.json());
  if (row.id!==target.id || row.slug!==target.slug || !isPublicShortUrl(row) ||
      response.headers.get('ETag')!=='"sl-'+target.id+'-v'+row.revision+'"') {
    throw new Error('Unexpected report link');
  }
  return row.shortUrl;
}

export class SearchChanged extends Error {}

export async function searchLinks(q:string, pages:(SearchPage|PagePosition)[], signal:AbortSignal):Promise<SearchPage> {
  const cursor=pages.at(-1)?.nextCursor;
  if (pages.length && !cursor) throw new SearchChanged();
  const {items,nextCursor}=await internalList({q,limit:10,...(cursor && {cursor})},signal);
  const ids=new Set<string>(), urls=new Set<string>();
  for (const page of pages) {
    if (nextCursor && page.nextCursor===nextCursor) throw new SearchChanged();
    for (const item of page.items ?? []) { ids.add(item.id); urls.add(item.shortUrl); }
  }
  if (items.length>10 || (pages.length && !items.length) ||
      (nextCursor!==null && (!nextCursor || nextCursor.length>140 || !items.length))) {
    throw new SearchChanged();
  }
  const rows=items.map(item=>{
    const {id,shortUrl,title}=item;
    if (ids.has(id) || urls.has(shortUrl) || !isPublicShortUrl(item) || item.status==='deleted' ||
        item.etag!=='"sl-'+id+'-v'+item.revision+'"') throw new SearchChanged();
    ids.add(id);
    urls.add(shortUrl);
    return {id,shortUrl,title:title.includes(item.destinationUrl) ? '' : title.trim()};
  });
  return {items:rows,nextCursor};
}

function matches(daily:{date:string}[],filters:Filters) {
  return daily.length===days(filters) && daily.every((item,index)=>
    Date.parse(item.date)===Date.parse(filters.from)+index*DAY);
}

export async function loadAnalytics(filters:Filters,id:string|undefined,signal:AbortSignal) {
  const path=id ? 'links/'+linkId.parse(id)+'/analytics' : 'analytics/overview';
  const params=new URLSearchParams(query(filters));
  params.delete('compare');
  const response=await read(path,params,signal);
  const data=analyticsReport.parse(await response.json());
  const start=Date.parse(filters.from)-JST;
  if (data.link?.id!==id || !matches(data.daily,filters) || data.dimension?.name!==filters.dimension ||
      new Set(data.dimension.values.map(row=>row.value)).size!==data.dimension.values.length ||
      (filters.hourly ? data.hourly?.length!==days(filters)*24 : data.hourly!==null) ||
      data.hourly?.some((row,i)=>Date.parse(row.hour)!==start+i*3_600_000)) {
    throw new Error('Unexpected analytics period');
  }
  return data;
}

export async function loadRanking(filters:Filters,signal:AbortSignal) {
  const {from,through}=filters;
  const response=await read('analytics/top-links',new URLSearchParams({from,through}),signal);
  const data=analyticsTopLinks.parse(await response.json());
  if (!matches(data.daily,filters) || new Set(data.links.map(link=>link.id)).size!==data.links.length) {
    throw new Error('Unexpected ranking');
  }
  return data;
}

export function errorText(error:unknown) {
  switch ((error as {status?:number})?.status) {
    case 401: return 'ログインの有効期限が切れました。再ログインしてください。';
    case 403: return 'この分析を表示する権限がありません。';
    case 404: return '対象のリンクを確認できませんでした。';
    case 429: return 'しばらく待ってから再試行してください。';
    case 503: return '分析サービスは現在利用できません。設定または集計の状態を確認してください。';
    default: return '分析を読み込めませんでした。接続を確認して再試行してください。';
  }
}

// A partial day can have an observed zero (for example, no bot among the
// recorded redirects). A gap elsewhere still prevents a zero period total.
export function summarize(rows:Row[]) {
  const sampled=rows.some(row=>row.sampled!==null) ? rows.filter(row=>row.sampled===true).length : null;
  const incomplete=rows.filter(row=>row.status!=='complete').length;
  const sum=(field:'clicks'|'botClicks')=>{
    const total=rows.reduce((n,r)=>n+(r[field] ?? 0),0);
    return total===0 && rows.some(r=>r[field]===null || r.status==='missing' || r.status==='unrecorded') ? null : total;
  };
  return {sampled,incomplete,clicks:sum('clicks'),botClicks:sum('botClicks')};
}

export type Grouping='day'|'week'|'month'|'year';
function buckets(rows:Row[],grouping:Grouping) {
  const groups=new Map<string,Row[]>();
  for (const row of rows) {
    const day=Date.parse(row.date);
    const monday=day-((new Date(day).getUTCDay()+6)%7)*DAY;
    const label=grouping==='day' ? row.date : grouping==='week' ? new Date(monday).toISOString().slice(0,10)
      : row.date.slice(0,grouping==='month'?7:4);
    const group=groups.get(label) ?? [];
    group.push(row);
    groups.set(label,group);
  }
  return [...groups.values()];
}

function describeBucket(group:Row[]) {
  const first=group[0]!;
  const {sampled,incomplete,clicks,botClicks}=summarize(group);
  const quality=group.length===1 ? statusLabels[first.status] :
    (incomplete ? '未完了 '+incomplete+'日' : '集計済み');
  return {label:group.length===1 ? first.date : first.date+' 〜 '+group.at(-1)!.date,
    quality:quality+(sampled?'・サンプリング':''),clicks,botClicks};
}

export function series(rows:Row[],grouping:Grouping) {
  return buckets(rows,grouping).map(describeBucket);
}

// Cut both periods at the same elapsed-day offsets. Independently bucketing
// each calendar period (e.g. across February) produces incomparable spans.
export function pairedSeries(current:Row[],previous:Row[],grouping:Grouping) {
  if (current.length!==previous.length) return [];
  let offset=0;
  const describe=(rows:Row[])=>{
    const bucket=describeBucket(rows);
    return {...bucket,quality:bucket.quality+(rows.some(day=>day.sampled===null)?'・サンプリング判定不明':''),
      observed:rows.filter(day=>day.clicks!==null).length,days:rows.length};
  };
  return buckets(current,grouping).map(group=>{
    const start=offset;
    offset+=group.length;
    return {start:start+1,end:offset,current:describe(group),previous:describe(previous.slice(start,offset))};
  });
}

type DimensionValues=NonNullable<AnalyticsReport['dimension']>['values'];
export function periodBreakdown(current:DimensionValues,previous:DimensionValues) {
  const now=new Map(current.map(row=>[row.value,row.clicks]));
  const before=new Map(previous.map(row=>[row.value,row.clicks]));
  // Top lists are bounded; an omitted category is never evidence of zero.
  return [...new Set([...now.keys(),...before.keys()])].map(value=>({
    value,current:now.get(value) ?? null,previous:before.get(value) ?? null,
  }));
}
