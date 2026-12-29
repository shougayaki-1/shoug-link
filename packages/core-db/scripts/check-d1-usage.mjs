import { readLocalJson, utcMillis } from './read-local-json.mjs';

// Account totals already include individual databases. Never add them together.
const scopes = {
  dailyRowsRead:'account', dailyRowsWritten:'account', accountBytes:'account',
  coreBytes:'core', analyticsBytes:'analytics',
};
const activities = [
  [75, 'core', 'clickNotifications'],
  [80, 'core', 'metadata'],
  [85, 'core', 'linkHealth'],
  [90, 'analytics', 'detailRollups'],
  [95, 'core', 'noncriticalWebhooks'],
];
const thresholds = [60, ...activities.map(([at]) => at), 100];

function assess(used, limit) {
  // Round down only after exact integer division, including at the 95% boundary.
  const percent = Number(BigInt(used) * 10000n / BigInt(limit)) / 100;
  const threshold = thresholds.findLast(at => percent >= at) ?? 0;
  const level = threshold >= 95 ? 'P1' : threshold >= 80 ? 'P2' : threshold ? 'warning' : 'below-warning';
  return { level, percent, threshold };
}

function measurement(value, daily, maxAgeSeconds, now) {
  if (value == null) return { reason:'missing-reading' };
  const { used, limit, observedAt } = value;
  const timed = maxAgeSeconds !== undefined;
  if (typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(name => name !== 'used' && name !== 'limit' && !(timed && name === 'observedAt')) ||
      (used != null && (!Number.isSafeInteger(used) || used < 0)) ||
      (limit != null && (!Number.isSafeInteger(limit) || limit <= 0))) throw Error('Invalid reading');
  if (!timed) return { used, limit };
  if (observedAt == null) return { reason:'missing-time' };
  const time = utcMillis(observedAt);
  if (time > now) return { reason:'future' };
  const previousDay = daily && Math.floor(time / 86400000) !== Math.floor(now / 86400000);
  if (previousDay || now - time > maxAgeSeconds * 1000) {
    const result = { reason:previousDay ? 'previous-day' : 'stale' };
    // Keep a historical alert visible without using stale values in totals or recommendations.
    if (used != null && limit != null) {
      const { level, threshold } = assess(used, limit);
      if (threshold) result.previousLevel = level;
    }
    return result;
  }
  return { used, limit, time };
}

function reading(value, scope, active, unit) {
  const { used, limit } = value;
  if (used == null || limit == null) {
    if (!unit) return { level:'unknown' };
    if (value.reason) return { level:'unknown', ...value };
    return { level:'unknown', reason:used == null ? 'missing-used' : 'missing-limit' };
  }
  const result = assess(used, limit);
  const review = activities.filter(([at, db, name]) =>
    result.threshold >= at && (scope === 'account' || scope === db) && active.includes(name)
  ).map(([, , name]) => name);
  if (unit) {
    result.unit = unit;
    result.remaining = Math.max(0, limit - used);
    if (used > limit) result.overBy = used - limit;
  }
  return { ...result, review };
}

export function checkD1Usage(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(name => !Object.hasOwn(scopes, name) && name !== 'active' && name !== 'maxAgeSeconds')) {
    throw Error('Invalid input');
  }
  const { active = [], maxAgeSeconds } = input;
  const timed = maxAgeSeconds !== undefined;
  if (timed && (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds <= 0 || !Number.isSafeInteger(maxAgeSeconds * 1000))) {
    throw Error('Invalid maximum age');
  }
  if (!Array.isArray(active) || active.some(name => !activities.some(([, , id]) => name === id))) {
    throw Error('Unknown activity');
  }
  const report = {};
  const measurements = {};
  for (const [name, scope] of Object.entries(scopes)) {
    const daily = name.startsWith('daily');
    measurements[name] = measurement(input[name], daily, maxAgeSeconds, now);
    report[name] = reading(measurements[name], scope, active, timed && (daily ? 'rows' : 'bytes'));
  }
  // The account may contain other databases. Compare only simultaneous samples.
  const { accountBytes:account, coreBytes, analyticsBytes } = measurements;
  const known = [coreBytes, analyticsBytes].filter(db => db.used != null);
  const aligned = known.filter(db => db.time === account.time);
  const subtotal = aligned.reduce((bytes, db) => bytes + BigInt(db.used), 0n);
  if (account.used != null) {
    const inconsistent = BigInt(account.used) < subtotal;
    const differentTimes = known.length !== aligned.length;
    if (inconsistent || differentTimes) {
      if (report.accountBytes.level === 'below-warning') report.accountBytes = { level:'unknown' };
      if (inconsistent) report.accountBytes.inconsistent = true;
      if (differentTimes) report.accountBytes.reason ??= 'different-times';
      delete report.accountBytes.remaining;
    }
  }
  if (timed && account.limit != null && (account.used == null || report.accountBytes.inconsistent)) {
    // A contradiction leaves both sources in doubt. Use the subtotal only
    // to prioritize remeasurement, never to replace the total or its review.
    const assessment = assess(subtotal, account.limit);
    const field = account.used == null ? 'lowerBound' : 'subtotalAdvisory';
    if (assessment.threshold) report.accountBytes[field] = assessment;
  }
  return report;
}

if (import.meta.main) {
  try {
    const report = checkD1Usage(await readLocalJson());
    console.log(JSON.stringify(report, null, 2));
    if (Object.values(report).some(item => item.level !== 'below-warning')) process.exitCode = 1;
  } catch {
    console.error('Expected redacted D1 usage JSON on stdin (up to 1 MiB)');
    process.exitCode = 2;
  }
}
