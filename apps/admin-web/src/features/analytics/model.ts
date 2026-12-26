import { analyticsDimension, analyticsPeriod, analyticsReport, analyticsTopLinks,
  type AnalyticsDimension, type AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import { linkId } from '@shoug-link/admin-contract/links';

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

async function read(path:string,params:URLSearchParams,signal:AbortSignal) {
  const response=await fetch('/internal/api/'+path+'?'+params,{
    headers:{'X-Shoug-Web':'1'}, credentials:'same-origin', mode:'same-origin', redirect:'error',
    referrerPolicy:'no-referrer', cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
  });
  if (response.status!==200 || response.headers.get('content-type')?.split(';')[0]!=='application/json') {
    throw Object.assign(new Error('Analytics unavailable'),{status:response.status});
  }
  return response.json() as Promise<unknown>;
}

function matches(daily:{date:string}[],filters:Filters) {
  return daily.length===days(filters) && daily.every((item,index)=>
    Date.parse(item.date)===Date.parse(filters.from)+index*DAY);
}

export async function loadAnalytics(filters:Filters,id:string|undefined,signal:AbortSignal) {
  const path=id ? 'links/'+linkId.parse(id)+'/analytics' : 'analytics/overview';
  const params=new URLSearchParams(query(filters));
  params.delete('compare');
  const data=analyticsReport.parse(await read(path,params,signal));
  const start=Date.parse(filters.from)-JST;
  if (data.link?.id!==id || !matches(data.daily,filters) || data.dimension?.name!==filters.dimension ||
      (filters.hourly ? data.hourly?.length!==days(filters)*24 : data.hourly!==null) ||
      data.hourly?.some((row,i)=>Date.parse(row.hour)!==start+i*3_600_000)) {
    throw new Error('Unexpected analytics period');
  }
  return data;
}

export async function loadRanking(filters:Filters,signal:AbortSignal) {
  const {from,through}=filters;
  const data=analyticsTopLinks.parse(await read('analytics/top-links',new URLSearchParams({from,through}),signal));
  if (!matches(data.daily,filters)) throw new Error('Unexpected ranking period');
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

// A known zero on a single day cannot turn a gap elsewhere into a zero total.
export function summarize(rows:Row[]) {
  const sampled=rows.filter(row=>row.sampled===true).length;
  const incomplete=rows.filter(row=>row.status!=='complete').length;
  const sum=(field:'clicks'|'botClicks')=>{
    const total=rows.reduce((n,r)=>n+(r[field] ?? 0),0);
    return total===0 && rows.some(r=>r[field]===null || r.status!=='complete') ? null : total;
  };
  return {sampled,incomplete,clicks:sum('clicks'),botClicks:sum('botClicks')};
}

export type Grouping='day'|'week'|'month'|'year';
export function series(rows:Row[],grouping:Grouping) {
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
  return [...groups.values()].map(group=>{
    const first=group[0]!;
    const {sampled,incomplete,clicks,botClicks}=summarize(group);
    const quality=group.length===1 ? statusLabels[first.status] :
      (incomplete ? '未完了 '+incomplete+'日' : '集計済み');
    return {label:group.length===1 ? first.date : first.date+' 〜 '+group.at(-1)!.date,
      quality:quality+(sampled?'・サンプリング':''),clicks,botClicks};
  });
}
