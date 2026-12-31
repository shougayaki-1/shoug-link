import { aggregate, type DaySnapshot } from './aggregate.js';

interface Statement {
  bind(...values:(string|number|null)[]):Statement;
}

export interface AnalyticsD1 {
  prepare(sql:string):Statement;
  batch(statements:Statement[]):Promise<{
    success:boolean;
    meta:{changes:number};
    results?:unknown[];
  }[]>;
}

export async function batch(db:AnalyticsD1, statements:Statement[]) {
  try {
    const result=await db.batch(statements);
    if (result.length!==statements.length || result.some(r=>!r.success)) throw Error();
    return result;
  } catch {
    throw new Error('analytics-storage-unavailable');
  }
}

function runId(now:number):string {
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  let stamp=BigInt(now);
  for (let i=5;i>=0;i--) { bytes[i]=Number(stamp & 255n); stamp>>=8n; }
  bytes[6]=(bytes[6]! & 15) | 0x70;
  bytes[8]=(bytes[8]! & 63) | 0x80;
  const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

/** Replace one complete dataset day, never a per-link slice. observedAt fences late jobs. */
export async function replaceAnalyticsDay(db:AnalyticsD1, snapshot:DaySnapshot) {
  const now=Date.now();
  const {date,coverage,observedAt}=snapshot;
  const {start,end,sampled,daily,hourly,buckets}=aggregate(snapshot,now);
  const id=runId(now);
  const s=(sql:string,...values:(string|number|null)[])=>db.prepare(sql).bind(...values);
  // This anchor and every subsequent write share one D1 transaction. A delayed,
  // duplicate or lower-coverage attempt has no anchor and cannot touch older rows.
  const admitted='EXISTS(SELECT 1 FROM analytics_rollup_runs WHERE id=? AND completed_at IS NULL)';
  const statements=[
    s(`INSERT INTO analytics_rollup_runs(id,period_start,period_end,status,started_at)
       SELECT ?,?,?,?,? WHERE NOT EXISTS (
         SELECT 1 FROM analytics_quality WHERE date=? AND
           (run_id LIKE 'direct:%' OR observed_at>=? OR (status='complete' AND ?<>'complete')
             OR (status='partial' AND ?='missing')))`,
      id,start,end,coverage,now,date,observedAt,coverage,coverage),
    s(`DELETE FROM analytics_daily WHERE date=? AND ${admitted}`,date,id),
    s(`DELETE FROM analytics_hourly WHERE hour>=? AND hour<? AND ${admitted}`,start,end,id),
    s(`DELETE FROM analytics_dimensions WHERE date=? AND ${admitted}`,date,id),
  ];
  // Each bound JSON array is at most 1,000 fixed-width, ASCII-only aggregates.
  function insert(rows:unknown[],query:string,...args:string[]) {
    for (let i=0;i<rows.length;i+=1000) {
      statements.push(s(`${query} FROM json_each(?) WHERE ${admitted}`,
        ...args,JSON.stringify(rows.slice(i,i+1000)),id));
    }
  }
  insert(daily,`INSERT INTO analytics_daily(date,link_id,clicks,bot_clicks)
    SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[2]'),json_extract(value,'$[3]')`,date);
  insert(hourly,`INSERT INTO analytics_hourly(link_id,hour,clicks,bot_clicks)
    SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]')`);
  insert(buckets,`INSERT INTO analytics_dimensions(date,link_id,dimension,value,clicks)
    SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]')`,date);
  statements.push(s(`INSERT INTO analytics_quality(date,status,sampling_detected,observed_at,run_id)
    SELECT ?,?,?,?,? WHERE ${admitted} ON CONFLICT(date) DO UPDATE SET status=excluded.status,
    sampling_detected=excluded.sampling_detected, observed_at=excluded.observed_at,run_id=excluded.run_id`,
    date,coverage,coverage==='missing'?null:Number(sampled),observedAt,id,id));
  if (coverage==='complete') {
    statements.push(s(`INSERT INTO analytics_checkpoints(dataset,last_completed_at)
      SELECT 'redirect-v1',? WHERE ${admitted} ON CONFLICT(dataset) DO UPDATE SET
      last_completed_at=max(last_completed_at,excluded.last_completed_at)`,end,id));
  }
  // Close the write guard in the same transaction. Even replaying the original
  // serialized batch after a newer run cannot use a previous run as its anchor.
  statements.push(s(`UPDATE analytics_rollup_runs SET completed_at=
      CAST(strftime('%s','now') AS INTEGER)*1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      WHERE id=? AND completed_at IS NULL`,id));
  const [anchor]=await batch(db,statements);
  return {applied:anchor?.meta.changes===1};
}
