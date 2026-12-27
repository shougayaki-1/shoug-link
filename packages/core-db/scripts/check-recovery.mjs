// Compare two offline, quiescent Core snapshots. No database values in output.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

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

function coreSchema(db) {
  return db.prepare(schema).all().filter(row =>
    row.type !== 'table' || platformTables.get(row.name) !== row.sql);
}

function openSnapshot(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function rows(db, table) {
  const keys = db.prepare(`PRAGMA table_info("${table}")`).all()
    .filter(c => c.pk).sort((a,b) => a.pk - b.pk).map(c => `"${c.name}"`);
  if (!keys.length) throw Error();
  // The subscription watermark uses rowid to break ties within a timestamp.
  const cursor = table === 'outbox_events' ? 'rowid AS recovery_cursor,' : '';
  const statement = db.prepare(`SELECT ${cursor} * FROM "${table}" ORDER BY ${keys.join(',')}`);
  statement.setReadBigInts(true);
  return statement.iterate();
}

function compare([source, restored, ...extra]) {
  if (!source || !restored || extra.length) return 'expected two local files';
  const a = statSync(source, {bigint:true});
  const b = statSync(restored, {bigint:true});
  if (!a.isFile() || !b.isFile() || (a.dev === b.dev && a.ino === b.ino)) return 'expected distinct files';
  const reference = new DatabaseSync(':memory:');
  const snapshots = [];
  try {
    const root = new URL('../migrations/', import.meta.url);
    for (const file of readdirSync(root).filter(f => f.endsWith('.sql')).sort()) {
      reference.exec(readFileSync(new URL(file, root), 'utf8'));
    }
    const expected = coreSchema(reference);
    for (const path of [source, restored]) {
      const db = openSnapshot(path);
      snapshots.push(db);
      if (!isDeepStrictEqual(coreSchema(db), expected)) return 'schema mismatch';
      if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
          db.prepare('PRAGMA foreign_key_check').get()) return 'integrity failure';
    }
    for (const {type, name} of expected) {
      if (type !== 'table') continue;
      const [left, right] = snapshots.map(db => rows(db, name));
      for (;;) {
        const x = left.next(), y = right.next();
        if (x.done && y.done) break;
        if (x.done || y.done || !isDeepStrictEqual(x.value, y.value)) return 'mismatch in ' + name;
      }
    }
  } finally {
    for (const db of snapshots) db.close();
    reference.close();
  }
}

try {
  const failure = compare(process.argv.slice(2));
  if (failure) {
    console.error(failure);
    process.exitCode = 1;
  } else {
    console.log('Core snapshots match, including outbox rowids');
  }
} catch {
  console.error('Core recovery comparison unavailable');
  process.exitCode = 1;
}
