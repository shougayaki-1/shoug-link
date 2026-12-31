import { aggregate, DAY, dayLabel, type RedirectSample } from './aggregate.js';
import { batch, type AnalyticsD1 } from './storage.js';

const dailyCap=1000;
// Optimise already-full days in a warm isolate; only the database enforces the cap.
const fullDays=new WeakMap<AnalyticsD1,number>();

/**
 * Low-volume direct collection. Only independent counters reach D1, never an
 * event, a stream of timestamps or a joint profile. No retry on uncertain writes.
 */
export async function incrementRedirect(db:AnalyticsD1, point:RedirectSample, allowedReferrerDomains:string[] = []) {
  const at=point.timestampMs, date=dayLabel(at), utcDay=Math.floor(at/DAY);
  if (fullDays.get(db)===utcDay) return;
  if (point.sampleInterval!==1) throw new RangeError('direct-weight');
  const {start,end,hourly,buckets}=aggregate({date,observedAt:at,coverage:'partial',samples:[point],
    allowedReferrerDomains},at);
  const [link,hour,,bot]=hourly[0]!;
  const run='direct:'+date;
  const s=(sql:string,...args:(string|number)[])=>db.prepare(sql).bind(...args);
  // Never mix snapshot and direct collection on the same day, in either direction.
  const room='NOT EXISTS(SELECT 1 FROM analytics_direct_budget WHERE utc_day=? AND accepted>=?)';
  const ours='EXISTS(SELECT 1 FROM analytics_quality WHERE date=? AND run_id=?)';
  const allowed=ours+' AND '+room;
  const guard=[date,run,utcDay,dailyCap] as const;
  const result=await batch(db,[
    s(`INSERT INTO analytics_rollup_runs(id,period_start,period_end,status,started_at,completed_at)
      SELECT ?,?,?,'partial',?,? WHERE NOT EXISTS (SELECT 1 FROM analytics_quality WHERE date=?) AND ${room}
      ON CONFLICT(id) DO NOTHING`,run,start,end,hour,hour,date,utcDay,dailyCap),
    s(`INSERT INTO analytics_quality(date,status,sampling_detected,observed_at,run_id)
      SELECT ?,'partial',0,?,? WHERE EXISTS (SELECT 1 FROM analytics_rollup_runs WHERE id=?) AND ${room}
      ON CONFLICT(date) DO NOTHING`,date,hour,run,run,utcDay,dailyCap),
    s(`INSERT INTO analytics_daily(date,link_id,clicks,bot_clicks)
      SELECT ?,?,1,? WHERE ${allowed} ON CONFLICT(date,link_id) DO UPDATE SET
      clicks=clicks+1,bot_clicks=bot_clicks+excluded.bot_clicks`,date,link,bot,...guard),
    s(`INSERT INTO analytics_hourly(hour,link_id,clicks,bot_clicks)
      SELECT ?,?,1,? WHERE ${allowed} ON CONFLICT(hour,link_id) DO UPDATE SET
      clicks=clicks+1,bot_clicks=bot_clicks+excluded.bot_clicks`,hour,link,bot,...guard),
    s(`INSERT INTO analytics_dimensions(date,link_id,dimension,value,clicks)
      SELECT ?,?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),1 FROM json_each(?) WHERE ${allowed}
      ON CONFLICT(date,dimension,link_id,value) DO UPDATE SET clicks=clicks+1`,
      date,link,JSON.stringify(buckets.map(([,name,value])=>[name,value])),...guard),
    s(`INSERT INTO analytics_direct_budget(utc_day,accepted) SELECT ?,1 WHERE ${allowed}
      ON CONFLICT(utc_day) DO UPDATE SET accepted=accepted+1,
      capped_hour=CASE WHEN accepted+1=? THEN ? ELSE NULL END`,utcDay,...guard,dailyCap,hour),
    s('SELECT accepted FROM analytics_direct_budget WHERE utc_day=?',utcDay),
  ]);
  if ((result.at(-1)?.results?.[0] as {accepted?:number}|undefined)?.accepted===dailyCap)
    fullDays.set(db,utcDay);
}
