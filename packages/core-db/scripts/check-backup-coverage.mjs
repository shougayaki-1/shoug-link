// Evaluate a redacted, local inventory. No credentials, storage APIs or deletion plan.
import { readLocalJson } from './read-local-json.mjs';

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
  const time = Date.parse(record.capturedAt);
  if (!Number.isFinite(time) || time < 0 || time > now) throw Error('Invalid recovery time');
  const iso = new Date(time).toISOString();
  if (record.capturedAt !== iso && record.capturedAt !== iso.replace('.000Z', 'Z')) throw Error('Expected UTC');
  return time;
}

export function backupCoverage(records, now = Date.now()) {
  if (!Array.isArray(records)) throw Error('Invalid inventory');
  const times = new Set();
  const verified = [];
  const unverified = { pair:0, key:0, external:0 };
  let latest;
  for (const record of records) {
    const time = captureTime(record, now);
    if (times.has(time)) throw Error('Ambiguous recovery time');
    times.add(time);
    const missing = checks.filter(name => !record[name + 'Verified']);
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
  return { complete, within24h, unverified, throughUTC:periodStart('daily', anchor), gaps };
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
