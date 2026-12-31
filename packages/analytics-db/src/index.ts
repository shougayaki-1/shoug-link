import { DAY, HOUR, dayLabel, dayStart, dimensions, validId, type Dimension, type Coverage } from './aggregate.js';
import { batch, type AnalyticsD1 } from './storage.js';

export { incrementRedirect } from './direct.js';
export { replaceAnalyticsDay, type AnalyticsD1 } from './storage.js';
export { dimensions, type Dimension, type Coverage, type DaySnapshot, type RedirectSample } from './aggregate.js';

export interface AnalyticsQuery {
  /** Inclusive Japan dates, YYYY-MM-DD. */
  from:string;
  through:string;
  linkId?:string;
  // 'link' is a read-only ranking over daily counts, never a stored dimension.
  dimension?:Dimension|'link';
  hourly?:boolean;
}

type Counts = {clicks:number|null; botClicks:number|null};
type Quality = {status:Coverage|'unrecorded'; sampled:boolean|null};
type Daily = Counts & Quality & {date:string; uniqueEstimate:null; directCapReached?:true};
type Hourly = Counts & Quality & {hour:string};
type DailyRecord = Counts & {date:string; status:Coverage; sampled:number|null};
type Value = {value:string; clicks:number};

function counts({status,sampled}:Quality, row?:Counts): Counts {
  const absent=status==='complete' && sampled===false ? 0 : null;
  return { clicks:row?.clicks ?? absent, botClicks:row?.botClicks ?? absent };
}

/** All projections are from a single batch snapshot. Unobserved periods have null counts. */
export async function readAnalytics(db:AnalyticsD1, query:AnalyticsQuery) {
  const {from,through,linkId,dimension,hourly=false}=query;
  const start=dayStart(from);
  const end=dayStart(through)+DAY;
  if (end<=start || end-start>366*DAY || (linkId!==undefined && !validId(linkId)) ||
      (dimension!==undefined && (dimension==='link' ? linkId!==undefined : !dimensions.includes(dimension))) || typeof hourly!=='boolean') {
    throw new RangeError('invalid-analytics-query');
  }
  if (hourly && (end-start>90*DAY || start<Date.now()-90*DAY)) {
    throw new RangeError('analytics-hourly-retention');
  }
  const filter=linkId?' AND a.link_id=?':'';
  const ids=linkId?[linkId]:[];
  const statements=[
    db.prepare(`SELECT q.date,q.status,q.sampling_detected AS sampled,
        SUM(a.clicks) AS clicks,SUM(a.bot_clicks) AS botClicks
      FROM analytics_quality q LEFT JOIN analytics_daily a ON q.date=a.date${filter}
      WHERE q.date BETWEEN ? AND ? GROUP BY q.date`).bind(...ids,from,through),
  ];
  if (hourly) {
    statements.push(db.prepare(`SELECT hour,SUM(clicks) AS clicks,SUM(bot_clicks) AS botClicks
      FROM analytics_hourly a WHERE hour>=? AND hour<?${filter} GROUP BY hour`).bind(start,end,...ids));
  }
  if (dimension==='link') {
    statements.push(db.prepare(`SELECT link_id AS value,SUM(clicks) AS clicks FROM analytics_daily
      WHERE date BETWEEN ? AND ? GROUP BY link_id ORDER BY clicks DESC,link_id LIMIT 51`).bind(from,through));
  } else if (dimension) {
    statements.push(db.prepare(`SELECT value,SUM(clicks) AS clicks FROM analytics_dimensions a
      WHERE date BETWEEN ? AND ? AND dimension=?${filter}
      GROUP BY value ORDER BY clicks DESC,value LIMIT 201`).bind(from,through,dimension,...ids));
  }
  statements.push(db.prepare(`SELECT utc_day,capped_hour FROM analytics_direct_budget
    WHERE utc_day BETWEEN ? AND ? AND capped_hour IS NOT NULL`).bind(Math.floor(start/DAY),Math.floor((end-1)/DAY)));
  const result=await batch(db,statements);
  if (result.some(r=>!Array.isArray(r.results))) throw new Error('analytics-storage-unavailable');
  const days=new Map((result[0]!.results as DailyRecord[]).map(row=>[row.date,row]));
  const hours=new Map(hourly ? (result[1]!.results as (Counts & {hour:number})[]).map(row=>[row.hour,row]) : []);
  const caps=new Map((result.at(-1)!.results as {utc_day:number;capped_hour:number}[]).map(r=>[r.utc_day,r.capped_hour]));
  const daily:Daily[]=[];
  const byHour:Hourly[]=[];
  for(let ms=start;ms<end;ms+=DAY) {
    const date=dayLabel(ms);
    const row=days.get(date);
    const quality:Quality={status:row?.status ?? 'unrecorded',sampled:row?.sampled==null?null:row.sampled===1};
    // A JST day overlaps exactly two UTC quota days; only flag it when it
    // overlaps the interval from the exhausted hour to the actual UTC reset.
    const utcDay=Math.floor(ms/DAY);
    const capped=[utcDay,utcDay+1].some(day=>caps.has(day) && caps.get(day)! < ms+DAY);
    daily.push({date,...quality,...counts(quality,row),uniqueEstimate:null,...(capped && {directCapReached:true as const})});
    if (hourly) {
      for(let at=ms;at<ms+DAY;at+=HOUR) {
        byHour.push({hour:new Date(at).toISOString(),...quality,...counts(quality,hours.get(at))});
      }
    }
  }
  const limit=dimension==='link' ? 50 : 200;
  const ranked=dimension ? result.at(-2)!.results as Value[] : [];
  return {
    timeZone:'Asia/Tokyo' as const,
    daily,
    hourly:hourly ? byHour : null,
    dimension:dimension ? {name:dimension,values:ranked.slice(0,limit),truncated:ranked.length>limit} : null,
  };
}
