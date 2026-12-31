// Compare two offline, quiescent snapshots. No database values in output.
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export function applyMigrations(db, stream) {
  if (stream !== 'core' && stream !== 'analytics') throw Error('Unknown migration stream');
  const root = new URL(stream === 'analytics' ? '../../analytics-db/migrations/' : '../migrations/', import.meta.url);
  const files = readdirSync(root).filter(name => name.endsWith('.sql')).sort();
  if (!files.length || files.some((name, i) => Number(/^(\d{4})_/.exec(name)?.[1]) !== i + 1)) {
    throw Error('Missing or ambiguous migration');
  }
  for (const file of files) db.exec(readFileSync(new URL(file, root), 'utf8'));
  return files.at(-1);
}

const schema = `SELECT type,name,tbl_name,sql FROM sqlite_schema
  WHERE name NOT GLOB 'sqlite_*' AND NOT (type='table' AND name='d1_migrations')
  ORDER BY type,name`;

// Platform tables may differ between the source and an offline restore.
// Exclude only exact definitions. An attached trigger or index still counts.
const platformTables = new Map([
  ['_cf_METADATA', `CREATE TABLE _cf_METADATA (
        key INTEGER PRIMARY KEY,
        value BLOB
      )`],
  ['_cf_KV', `CREATE TABLE _cf_KV (
        key TEXT PRIMARY KEY,
        value BLOB
      ) WITHOUT ROWID`],
]);

function applicationSchema(db) {
  return db.prepare(schema).all().filter(row =>
    row.type !== 'table' || platformTables.get(row.name) !== row.sql);
}

function standalone(path, original) {
  const current = statSync(path, { bigint:true });
  return current.nlink === 1n &&
    ['dev','ino','size','ctimeNs','mtimeNs'].every(field => current[field] === original[field]) &&
    ['-wal','-shm','-journal'].every(suffix => !lstatSync(path + suffix, { throwIfNoEntry:false }));
}

function openSnapshot(path) {
  // Even readOnly can create WAL sidecars. Only use immutable on standalone,
  // quiescent copies, checked before opening and again before reporting a match.
  const uri = pathToFileURL(path).href + '?mode=ro&immutable=1';
  const db = new DatabaseSync(uri, { readOnly: true, defensive: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function rows(db, table) {
  const columns = db.prepare(`PRAGMA table_xinfo("${table}")`).all();
  const keys = columns.filter(c => c.pk).sort((a,b) => a.pk - b.pk).map(c => `"${c.name}"`);
  if (!keys.length) throw Error();
  // Node 24.12 truncates SQLite text at NUL and can replace invalid UTF-8.
  // Preserve exact text bytes without converting BLOBs or rounding numbers.
  const values = columns.map(({name}) =>
    `CASE WHEN typeof("${name}")='text' THEN hex("${name}") ELSE "${name}" END`);
  // The subscription watermark uses rowid to break ties within a timestamp.
  if (table === 'outbox_events') values.unshift('rowid');
  const statement = db.prepare(`SELECT ${values.join(',')} FROM "${table}" ORDER BY ${keys.join(',')}`);
  statement.setReturnArrays(true);
  statement.setReadBigInts(true);
  return statement.iterate();
}

export function compareSnapshots(stream, sourcePath, restoredPath) {
  const source = realpathSync(sourcePath);
  const restored = realpathSync(restoredPath);
  const a = statSync(source, {bigint:true});
  const b = statSync(restored, {bigint:true});
  if (!a.isFile() || !b.isFile() || (a.dev === b.dev && a.ino === b.ino)) return 'expected distinct files';
  const stable = () => standalone(source, a) && standalone(restored, b);
  if (!stable()) return 'expected standalone snapshots';
  const reference = new DatabaseSync(':memory:');
  const snapshots = [];
  try {
    applyMigrations(reference, stream);
    const expected = applicationSchema(reference);
    for (const path of [source, restored]) {
      const db = openSnapshot(path);
      snapshots.push(db);
      if (!isDeepStrictEqual(applicationSchema(db), expected)) return 'schema mismatch';
      if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
          db.prepare('PRAGMA foreign_key_check').get()) return 'integrity failure';
    }
    const changed = [];
    for (const {type, name} of expected) {
      if (type !== 'table') continue;
      const [left, right] = snapshots.map(db => rows(db, name));
      for (;;) {
        const x = left.next(), y = right.next();
        if (x.done && y.done) break;
        if (x.done || y.done || !isDeepStrictEqual(x.value, y.value)) {
          changed.push(name);
          break;
        }
      }
    }
    // Both files may contain the same invalid reservation. The schema already
    // enforces at most one primary; require the same primary state as the
    // delete/restore writer (pausing a link does not disable its URL row).
    const invalidPrimaries = stream === 'core' && !changed.length
      ? snapshots[1].prepare(`SELECT count(*) AS affected FROM links l
          WHERE NOT EXISTS (SELECT 1 FROM public_urls p WHERE p.link_id=l.id AND p.is_primary=1
            AND p.enabled=(l.status<>'deleted') AND p.deleted_at IS l.deleted_at)`).get().affected
      : 0;
    if (!stable()) return 'snapshot changed during comparison';
    if (changed.length) return 'mismatch in ' + changed.join(', ');
    if (invalidPrimaries) return 'invalid primary URL reservations (affected links=' + invalidPrimaries + ')';
  } finally {
    for (const db of snapshots) db.close();
    reference.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const analytics = args[0] === '--analytics';
  if (analytics) args.shift();
  try {
    const failure = args.length !== 2 || args.some(path => !path || path.startsWith('--'))
      ? 'expected two local files'
      : compareSnapshots(analytics ? 'analytics' : 'core', ...args);
    if (failure) {
      console.error(failure);
      process.exitCode = 1;
    } else {
      console.log(analytics ? 'Analytics snapshots match' : 'Core snapshots match, including outbox rowids');
    }
  } catch {
    console.error((analytics ? 'Analytics' : 'Core') + ' recovery comparison unavailable');
    process.exitCode = 1;
  }
}
