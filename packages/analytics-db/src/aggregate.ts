export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const JST = 9 * HOUR;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const validId = (id: unknown): id is string => typeof id === 'string' && uuid.test(id);

export type Coverage = 'complete' | 'partial' | 'missing';
export const dimensions = ['domain', 'publicUrl', 'country', 'region', 'os', 'browser',
  'device', 'referrer', 'rule', 'bot', 'revision'] as const;
export type Dimension = typeof dimensions[number];

export interface RedirectSample {
  timestampMs: number;
  sampleInterval: number;
  indexes: readonly string[];
  blobs: readonly string[];
  doubles: readonly number[];
}

export interface DaySnapshot {
  date: string;
  observedAt: number;
  coverage: Coverage;
  samples: readonly RedirectSample[];
  allowedReferrerDomains?: readonly string[];
}

function valid(ok: unknown): asserts ok {
  if (!ok) throw new RangeError('invalid-analytics-snapshot');
}

export function dayStart(date: string): number {
  valid(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date));
  const ms = Date.parse(date + 'T00:00:00Z');
  valid(Number.isFinite(ms) && ms >= JST && new Date(ms).toISOString().slice(0,10) === date);
  return ms - JST;
}

export function dayLabel(ms: number): string {
  return new Date(ms + JST).toISOString().slice(0,10);
}

const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const unknown = 'unknown';

function values(blobs: readonly string[], revision: number, allowed: Set<string>): Record<Dimension,string> {
  valid(Array.isArray(blobs) && blobs.length === 12);
  const [domainId, publicUrl, country, region, os, browser, device, referrer, rule, visitor, bot, version] = blobs;
  valid(validId(domainId) && validId(publicUrl) && version === '1' && visitor === unknown);
  valid(typeof country === 'string' && (country === unknown || /^[A-Z]{2}$/.test(country)));
  valid(typeof region === 'string' && (region === unknown ||
    (/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(region) && region.startsWith(country + '-'))));
  valid(typeof os === 'string' && ['ios','android','windows','macos','linux',unknown].includes(os));
  valid(typeof browser === 'string' && ['safari','chrome','firefox','edge',unknown].includes(browser));
  valid(typeof device === 'string' && ['mobile','tablet','desktop',unknown].includes(device));
  valid(typeof referrer === 'string' && referrer.length <= 253 &&
    (referrer === 'other' || referrer === unknown || domain.test(referrer)));
  valid(rule === unknown || validId(rule));
  valid(typeof bot === 'string' && ['likely','verified',unknown].includes(bot));
  return { domain:domainId, publicUrl, country, region, os, browser, device,
    referrer:referrer === unknown || allowed.has(referrer) ? referrer : 'other', rule, bot,
    revision:String(revision) };
}

type Totals = [linkId:string, hour:number, clicks:number, botClicks:number];
type Bucket = [linkId:string, dimension:Dimension, value:string, clicks:number];

// All rows are already coalesced before touching D1. Clicks never cross-multiply dimensions.
export function aggregate(snapshot: DaySnapshot, now: number) {
  const {date,observedAt,coverage,samples,allowedReferrerDomains=[]} = snapshot;
  const start = dayStart(date);
  const end = start + DAY;
  valid(Number.isSafeInteger(observedAt) && observedAt >= start && observedAt <= now);
  valid(coverage === 'complete' || coverage === 'partial' || coverage === 'missing');
  valid(coverage !== 'complete' || observedAt >= end);
  valid(Array.isArray(samples) && samples.length <= 10_000 && (coverage !== 'missing' || !samples.length));
  valid(Array.isArray(allowedReferrerDomains) && allowedReferrerDomains.length <= 256 &&
    allowedReferrerDomains.every(value=>typeof value === 'string' && value.length<=253 && domain.test(value)));
  const allowed = new Set<string>(allowedReferrerDomains);

  const daily = new Map<string,Totals>();
  const hourly = new Map<string,Totals>();
  const buckets = new Map<string,Bucket>();
  let sampled = false;
  for (const sample of samples) {
    valid(sample && typeof sample === 'object');
    const {timestampMs, sampleInterval:weight, indexes, blobs, doubles} = sample;
    valid(Number.isSafeInteger(timestampMs) && timestampMs >= start && timestampMs < end && timestampMs <= observedAt);
    valid(Number.isSafeInteger(weight) && weight >= 1 && weight <= 1_000_000);
    valid(Array.isArray(indexes) && indexes.length === 1 && validId(indexes[0]));
    const id = indexes[0];
    valid(Array.isArray(doubles) && doubles.length === 4 && doubles[0] === 1 &&
      Number.isFinite(doubles[1]) && doubles[1] >= 0 && (doubles[2] === 302 || doubles[2] === 303) &&
      Number.isSafeInteger(doubles[3]) && doubles[3] >= 1);
    const point = values(blobs,doubles[3],allowed);
    const hour = timestampMs - timestampMs % HOUR;
    const bots = point.bot === unknown ? 0 : weight;
    sampled ||= weight > 1;
    const dayRow = daily.get(id) ?? [id,start,0,0];
    dayRow[2]+=weight;
    dayRow[3]+=bots;
    daily.set(id,dayRow);
    const key = id + ':' + hour;
    const hourRow = hourly.get(key) ?? [id,hour,0,0];
    hourRow[2]+=weight;
    hourRow[3]+=bots;
    hourly.set(key,hourRow);
    for (const dimension of dimensions) {
      const value = point[dimension];
      const key = id + ':' + dimension + ':' + value;
      const row = buckets.get(key) ?? [id,dimension,value,0];
      row[3]+=weight;
      buckets.set(key,row);
    }
    // Bound the batch independently of the input count (high cardinality).
    if (daily.size + hourly.size + buckets.size > 10_000) throw new RangeError('analytics-row-budget');
  }
  return {start,end,sampled,daily:[...daily.values()],hourly:[...hourly.values()],buckets:[...buckets.values()]};
}
