// Evaluate a redacted, local inventory. No credentials, storage APIs or deletion plan.
import { readLocalJson, utcMillis } from './read-local-json.mjs';

const day = 86400000;
const checks = ['pair', 'key', 'external'];
const periods = { daily:7, weekly:4, monthly:12 };

function periodStart(unit, time, offset = 0) {
  const date = new Date(time);
  if (unit === 'monthly') {
    date.setUTCMonth(date.getUTCMonth() - offset, 1);
    return date.toISOString().slice(0, 7);
  }
  const days = unit === 'daily' ? offset : (date.getUTCDay() + 6) % 7 + 7 * offset;
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function captureTime(record, now) {
  if (!record || typeof record.capturedAt !== 'string' || Object.keys(record).length !== checks.length + 1 ||
      checks.some(name => typeof record[name + 'Verified'] !== 'boolean')) throw Error('Invalid entry');
  const time = utcMillis(record.capturedAt);
  if (time > now) throw Error('Invalid recovery time');
  return time;
}

function reviewHistory({since, now, captures, verified, latestCapture}) {
  // Older weekly and monthly samples do not describe a continuous history.
  const times = verified.filter(time => time >= since).sort((a,b) => a - b);
  // The declared history may begin long before the first verified capture.
  // Count incomplete attempts separately, including one exactly at 'now'.
  const through = times[0] ?? now;
  let first;
  let unverifiedCaptures = 0;
  for (const time of captures) {
    if (time < since || time > through) continue;
    first = Math.min(first ?? time, time);
    if (time !== times[0]) unverifiedCaptures++;
  }
  const intervalsOver24h = [];
  for (let i = 1; i < times.length; i++) {
    const overdueMs = times[i] - times[i - 1] - day;
    if (overdueMs > 0) intervalsOver24h.push({
      from:new Date(times[i - 1]).toISOString(), through:new Date(times[i]).toISOString(), overdueMs,
    });
  }
  return {
    allCapturesSince:new Date(since).toISOString(),
    initialInterval:{
      through:new Date(through).toISOString(),
      firstCaptureAt:first === undefined ? null : new Date(first).toISOString(),
      unverifiedCaptures,
      elapsedMs:through - since,
      overdueMs:Math.max(0, through - since - day),
    },
    latestCapture,
    firstVerifiedAt:times.length ? new Date(times[0]).toISOString() : null,
    verifiedCount:times.length,
    intervalsOver24h,
  };
}

export function backupCoverage(input, now = Date.now()) {
  let records = input;
  let since;
  if (!Array.isArray(input)) {
    if (!input || Object.keys(input).length !== 2) throw Error('Invalid inventory');
    since = utcMillis(input.allCapturesSince);
    if (since > now) throw Error('Invalid review range');
    records = input.records;
  }
  if (!Array.isArray(records)) throw Error('Invalid inventory');
  const times = new Set();
  const verified = [];
  const unverified = { pair:0, key:0, external:0 };
  let latest;
  let newest;
  let latestCapture = null;
  for (const record of records) {
    const time = captureTime(record, now);
    if (times.has(time)) throw Error('Ambiguous recovery time');
    times.add(time);
    const missing = checks.filter(name => !record[name + 'Verified']);
    if (since !== undefined && (newest === undefined || time > newest)) {
      newest = time;
      latestCapture = { capturedAt:new Date(time).toISOString(), unverified:missing };
    }
    if (!missing.length) {
      verified.push(time);
      latest = Math.max(latest ?? time, time);
    }
    for (const name of missing) unverified[name]++;
  }

  // Do not require today's copy before the next 24h interval is due.
  // If no recent copy exists, still surface the gap through yesterday.
  const anchor = Math.max(now - day, latest ?? 0);
  const within24h = latest !== undefined && now - latest <= day;
  const gaps = {};
  for (const [unit, count] of Object.entries(periods)) {
    const present = new Set(verified.map(time => periodStart(unit, time)));
    gaps[unit] = Array.from({ length:count }, (_, i) => periodStart(unit, anchor, i))
      .filter(start => !present.has(start));
  }
  const complete = within24h && verified.length === records.length && Object.values(gaps).every(missing => !missing.length);
  return {
    complete, within24h,
    latestVerifiedAt:latest === undefined ? null : new Date(latest).toISOString(),
    nextDueAt:latest === undefined ? null : new Date(latest + day).toISOString(),
    unverified, throughUTC:periodStart('daily', anchor), gaps,
    ...(since === undefined ? {} : {review:reviewHistory({since, now, captures:times, verified, latestCapture})}),
  };
}

if (import.meta.main) {
  try {
    const report = backupCoverage(await readLocalJson());
    console.log(JSON.stringify(report, null, 2));
    if (!report.complete) process.exitCode = 1;
  } catch {
    console.error('Expected a redacted JSON backup inventory on stdin (up to 1 MiB)');
    process.exitCode = 2;
  }
}
