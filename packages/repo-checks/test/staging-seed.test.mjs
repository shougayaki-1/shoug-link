import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { prepareStagingSeed } from '../dist/staging-seed.js';

const fixture = {
  ownerId: '00000000-0000-7000-8000-000000000001',
  domainId: '00000000-0000-7000-8000-000000000002',
  issuer: 'https://fixture-team.cloudflareaccess.com',
  subject: 'synthetic-owner',
  hostname: 'short.test',
  verifiedAt: 1700000000000,
  createdAt: 1700000000001,
};

function open(t, input = fixture, through = Infinity) {
  const db = new DatabaseSync(':memory:', {enableForeignKeyConstraints: true});
  t.after(() => db.close());
  const root = new URL('../../core-db/migrations/', import.meta.url);
  db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const file of readdirSync(root).sort().slice(0, through)) {
    db.exec(readFileSync(new URL(file, root), 'utf8'));
    db.prepare('INSERT INTO d1_migrations(name) VALUES (?)').run(file);
  }
  const plan = prepareStagingSeed(input, (sql, ...values) => {
    for (const value of Object.values(input)) assert.ok(!sql.includes(String(value)));
    return () => db.prepare(sql).get(...values);
  });
  function apply() {
    db.exec('BEGIN');
    try {
      for (const statement of plan.batch) statement();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const counts = () => ['principals', 'principal_permissions', 'domains'].map(
    name => db.prepare('SELECT count(*) AS n FROM ' + name).get().n,
  );
  return {db, apply, counts, verified: () => plan.verify().verified};
}

test('seed once with exact grants, report only a boolean and reject drift', t => {
  const {db, apply, counts, verified} = open(t);
  assert.equal(verified(), 0);
  apply();
  assert.deepEqual(counts(), [1, 3, 1]);
  assert.equal(verified(), 1);
  assert.deepEqual(db.prepare('SELECT permission FROM principal_permissions ORDER BY permission')
    .all().map(row => row.permission), ['links:create', 'links:read', 'links:update']);
  assert.throws(apply, /NOT NULL/);
  assert.equal(verified(), 1);
  db.exec("UPDATE principal_permissions SET permission='links:delete' WHERE permission='links:update'");
  assert.equal(verified(), 0);
  assert.throws(apply, /NOT NULL/);
  assert.equal(verified(), 0);
});

test('any existing business data or unexpected schema blocks seed before writes', t => {
  const {db, apply, counts} = open(t);
  db.exec("INSERT INTO tags VALUES ('t','name','name',NULL,1)");
  assert.throws(apply, /NOT NULL/);
  assert.deepEqual(counts(), [0, 0, 0]);
  db.exec(`DELETE FROM tags;
    INSERT INTO jobs (id,type,payload_json,status,attempts,scheduled_at,dispatch_at,created_at,updated_at)
    VALUES ('old-job','metadata','{}','queued',0,1,1,1,1)`);
  assert.throws(apply, /NOT NULL/);
  assert.deepEqual(counts(), [0, 0, 0]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM jobs').get().n, 1);
  db.exec('DELETE FROM jobs; CREATE TABLE unrelated (id TEXT)');
  assert.throws(apply, /NOT NULL/);
  assert.deepEqual(counts(), [0, 0, 0]);
});

test('a missing permission or final insert failure rolls back every row', t => {
  const {db, apply, counts} = open(t);
  db.exec(`CREATE TRIGGER skip_read BEFORE INSERT ON principal_permissions
    WHEN NEW.permission='links:read' BEGIN SELECT RAISE(IGNORE); END`);
  assert.throws(apply, /NOT NULL/);
  assert.deepEqual(counts(), [0, 0, 0]);
  db.exec(`DROP TRIGGER skip_read;
    CREATE TRIGGER fail_last BEFORE INSERT ON domains BEGIN SELECT RAISE(ABORT,'blocked'); END`);
  assert.throws(apply, /blocked/);
  assert.deepEqual(counts(), [0, 0, 0]);
});

test('only the exact Staging redirect host is allowed outside .test', t => {
  const {apply, verified, db} = open(t, {...fixture, hostname: 's-dev.shoug.org'});
  apply();
  assert.equal(verified(), 1);
  db.exec('DELETE FROM d1_migrations WHERE id=5');
  assert.equal(verified(), 0);
});

test('the historical five-migration schema cannot receive an integrated seed', t => {
  const {apply, counts} = open(t, fixture, 5);
  assert.throws(apply, /NOT NULL|no such table/);
  assert.deepEqual(counts(), [0, 0, 0]);
});

test('missing, reordered, renamed or extra migrations fail closed before seed', t => {
  for (const change of [
    'DROP TABLE d1_migrations',
    'DELETE FROM d1_migrations WHERE id=3',
    'UPDATE d1_migrations SET id=18 WHERE id=1',
    'DELETE FROM d1_migrations WHERE id=14',
    'DELETE FROM d1_migrations WHERE id=15',
    'DELETE FROM d1_migrations WHERE id=16',
    'DELETE FROM d1_migrations WHERE id=17',
    "UPDATE d1_migrations SET name='0003_unknown.sql' WHERE id=3",
    "INSERT INTO d1_migrations(name) VALUES ('0018_future.sql')",
  ]) {
    const {db, apply, counts} = open(t);
    db.exec(change);
    assert.throws(apply, /NOT NULL|no such table: d1_migrations/);
    assert.deepEqual(counts(), [0, 0, 0]);
  }
});

test('reject invalid or out-of-scope inputs without binding or echoing identifiers', () => {
  for (const patch of [
    {ownerId: fixture.domainId}, {domainId: 'invalid'}, {subject: undefined},
    {subject: "owner' OR 1"}, {issuer: fixture.issuer + '/path'}, {hostname: 'short.example.org'},
    {hostname: 's.shoug.org'}, {hostname: 'link-dev.shoug.org'}, {hostname: 'other.s-dev.shoug.org'},
    {hostname: 's-dev.shoug.org.'}, {hostname: 'S-dev.shoug.org'},
    {hostname: 'short.test:443'}, {verifiedAt: fixture.createdAt + 1}, {createdAt: NaN},
  ]) {
    assert.throws(() => prepareStagingSeed({...fixture, ...patch}, () => assert.fail('bound invalid input')),
      {message: 'Invalid Staging seed'});
  }
});

test('local D1 metadata survives seeding but an unexpected table or layout still blocks it', t => {
  const {db, apply, verified, counts} = open(t);
  db.exec('CREATE TABLE _cf_METADATA (key INTEGER PRIMARY KEY, value BLOB, extra TEXT)');
  assert.throws(apply, /NOT NULL/);
  assert.deepEqual(counts(), [0, 0, 0]);
  db.exec(`DROP TABLE _cf_METADATA;
    CREATE TABLE _cf_METADATA (
        key INTEGER PRIMARY KEY,
        value BLOB
      );
    INSERT INTO _cf_METADATA VALUES (1, x'CAFE');
    CREATE TABLE _cf_METADATA_extra (id INTEGER)`);
  assert.throws(apply, /NOT NULL/);
  assert.deepEqual(counts(), [0, 0, 0]);
  db.exec('DROP TABLE _cf_METADATA_extra');
  apply();
  assert.equal(verified(), 1);
  assert.equal(db.prepare('SELECT hex(value) AS v FROM _cf_METADATA WHERE key=1').get().v, 'CAFE');
});

test('only the known hosted D1 metadata layout permits a seed', t => {
  const {db, apply, verified, counts} = open(t);
  db.exec('CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB, extra TEXT) WITHOUT ROWID');
  assert.throws(apply, /NOT NULL/);
  assert.deepEqual(counts(), [0, 0, 0]);
  db.exec(`DROP TABLE _cf_KV;
    CREATE TABLE _cf_KV (
        key TEXT PRIMARY KEY,
        value BLOB
      ) WITHOUT ROWID;
    INSERT INTO _cf_KV VALUES ('fixture', x'CAFE');
    CREATE TRIGGER unexpected AFTER INSERT ON _cf_KV BEGIN SELECT 1; END`);
  assert.throws(apply, /NOT NULL/);
  assert.deepEqual(counts(), [0, 0, 0]);
  db.exec('DROP TRIGGER unexpected');
  apply();
  assert.equal(verified(), 1);
  assert.equal(db.prepare('SELECT hex(value) AS v FROM _cf_KV').get().v, 'CAFE');
});
