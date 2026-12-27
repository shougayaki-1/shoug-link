import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, readdirSync, rmSync, linkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../scripts/check-recovery.mjs', import.meta.url));
const root = new URL('../migrations/', import.meta.url);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'core-check-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const paths = ['original','restored'].map(name => join(dir,name));
  for (const path of paths) {
    const db = new DatabaseSync(path);
    try {
      for (const file of readdirSync(root).filter(f=>f.endsWith('.sql')).sort()) {
        db.exec(readFileSync(new URL(file,root),'utf8'));
      }
      db.exec(`
        INSERT INTO principals VALUES('owner','owner',NULL,NULL,'private-marker',1,1,NULL);
        INSERT INTO principal_permissions VALUES('owner','links:read',1);
        INSERT INTO outbox_events(rowid,id,event_type,resource_id,payload_json,created_at)
          VALUES(9007199254740992,'event','link.create','sample','{}',1);
      `);
    } finally { db.close(); }
  }
  function edit(sql) {
    const db = new DatabaseSync(paths[1]);
    try { db.exec(sql); } finally { db.close(); }
  }
  function run(error, args = paths) {
    const result = spawnSync(process.execPath, ['--no-warnings',checker,...args], {encoding:'utf8'});
    assert.equal(result.status,error ? 1 : 0);
    assert.equal(result.stderr,error ? error+'\n' : '');
    assert.equal(result.stdout,error ? '' : 'Core snapshots match, including outbox rowids\n');
  }
  return {paths,edit,run};
}

test('offline comparison is read only and detects outbox renumbering beyond safe integer precision', t=>{
  const {paths,edit,run} = fixture(t);
  const before = paths.map(p=>readFileSync(p));
  run();
  assert.deepEqual(paths.map(p=>readFileSync(p)),before);
  edit('UPDATE outbox_events SET rowid=9007199254740993');
  run('mismatch in outbox_events');
});

test('permissions, dangling references and missing triggers block recovery without exposing rows', t=>{
  const {edit,run} = fixture(t);
  edit("INSERT INTO principal_permissions VALUES('owner','links:create',1)");
  run('mismatch in principal_permissions');
  edit("PRAGMA foreign_keys=OFF; DELETE FROM principals");
  run('integrity failure');
  edit('DROP TRIGGER keep_url_reservation');
  run('schema mismatch');
});

test('a second name for the same file or missing snapshot is never accepted', t=>{
  const {paths,run} = fixture(t);
  const alias = paths[0]+'-alias';
  run('Core recovery comparison unavailable',[paths[0],alias]);
  linkSync(paths[0],alias);
  run('expected distinct files',[paths[0],alias]);
});

test('only known D1 metadata layouts are excluded, never triggers or unknown tables', t=>{
  const {edit,run} = fixture(t);
  edit(`CREATE TABLE _cf_KV (
        key TEXT PRIMARY KEY,
        value BLOB
      ) WITHOUT ROWID;
    INSERT INTO _cf_KV VALUES ('fixture',x'AB');
    CREATE TABLE _cf_METADATA (
        key INTEGER PRIMARY KEY,
        value BLOB
      )`);
  run();
  edit('CREATE TRIGGER unexpected AFTER INSERT ON _cf_METADATA BEGIN SELECT 1; END');
  run('schema mismatch');
  edit('DROP TRIGGER unexpected; ALTER TABLE _cf_METADATA ADD COLUMN extra INTEGER');
  run('schema mismatch');
  edit('DROP TABLE _cf_METADATA; ALTER TABLE _cf_KV ADD COLUMN extra INTEGER');
  run('schema mismatch');
});
