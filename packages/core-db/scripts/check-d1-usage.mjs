import { readLocalJson } from './read-local-json.mjs';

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

function reading(value, scope, active) {
  if (value == null) return { level:'unknown' };
  const { used, limit } = value;
  if (typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(name => name !== 'used' && name !== 'limit') ||
      (used != null && (!Number.isSafeInteger(used) || used < 0)) ||
      (limit != null && (!Number.isSafeInteger(limit) || limit <= 0))) throw Error('Invalid reading');
  if (used == null || limit == null) return { level:'unknown' };

  // Round down only after exact integer division, including at the 95% boundary.
  const percent = Number(BigInt(used) * 10000n / BigInt(limit)) / 100;
  const threshold = thresholds.findLast(at => percent >= at) ?? 0;
  const level = threshold >= 95 ? 'P1' : threshold >= 80 ? 'P2' : threshold ? 'warning' : 'below-warning';
  const review = activities.filter(([at, db, name]) =>
    threshold >= at && (scope === 'account' || scope === db) && active.includes(name)
  ).map(([, , name]) => name);
  return { level, percent, threshold, review };
}

export function checkD1Usage(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(name => !Object.hasOwn(scopes, name) && name !== 'active')) throw Error('Invalid input');
  const { active = [] } = input;
  if (!Array.isArray(active) || active.some(name => !activities.some(([, , id]) => name === id))) {
    throw Error('Unknown activity');
  }
  const report = Object.fromEntries(Object.entries(scopes).map(([name, scope]) =>
    [name, reading(input[name], scope, active)]));
  // The account includes these databases and may include more. Even if one
  // reading is missing, a known subtotal is a lower bound on account usage.
  const subtotal = [input.coreBytes, input.analyticsBytes]
    .reduce((bytes, db) => db?.used == null ? bytes : bytes + BigInt(db.used), 0n);
  if (input.accountBytes?.used != null && BigInt(input.accountBytes.used) < subtotal) {
    if (report.accountBytes.level === 'below-warning') report.accountBytes = { level:'unknown' };
    report.accountBytes.inconsistent = true;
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
