import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, linkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../scripts/check-recovery.mjs', import.meta.url));
const drill = fileURLToPath(new URL('../scripts/drill-recovery.mjs', import.meta.url));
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
    const success = args[0] === '--analytics' ? 'Analytics snapshots match\n' : 'Core snapshots match, including outbox rowids\n';
    assert.equal(result.stdout,error ? '' : success);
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

test('a standalone WAL-mode snapshot remains untouched and a live WAL is never ignored', t=>{
  const {paths,edit,run} = fixture(t);
  edit('PRAGMA journal_mode=WAL');
  const restored = paths[1] + ' #復旧%.sqlite';
  renameSync(paths[1], restored);
  const args = [paths[0], restored];
  const before = readdirSync(dirname(restored));
  run(null, args);
  assert.deepEqual(readdirSync(dirname(restored)), before);

  const db = new DatabaseSync(restored);
  try {
    db.exec("UPDATE principals SET display_name='new-marker'");
    run('expected standalone snapshots', args);
  } finally { db.close(); }
  run('mismatch in principals', args);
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

test('the exact stored text matters even after an embedded NUL or invalid UTF-8', t=>{
  const {paths,edit,run} = fixture(t);
  const source = new DatabaseSync(paths[0]);
  try {
    for (const [first, second] of [['610062','610063'], ['6181','6182']]) {
      source.exec(`UPDATE principals SET display_name=CAST(x'${first}' AS TEXT)`);
      edit(`UPDATE principals SET display_name=CAST(x'${first}' AS TEXT)`);
      run();
      edit(`UPDATE principals SET display_name=CAST(x'${second}' AS TEXT)`);
      run('mismatch in principals');
    }
  } finally { source.close(); }
});

test('an incident can affect tombstones, active grants and retained grants at once', t=>{
  const {paths,edit,run} = fixture(t);
  const initial = `
    INSERT INTO domains VALUES('d','short.test','active',1,1,1,1);
    INSERT INTO links(id,destination_url,title,status,redirect_status,is_favorite,query_policy,revision,created_at,updated_at)
      VALUES('active','https://one.test/','a','active',302,0,'discard',1,1,1),
            ('unlimited','https://two.test/','b','paused',302,0,'discard',1,1,1);
    INSERT INTO public_urls VALUES
      ('a','active','d','primary',1,1,1,NULL),
      ('b','unlimited','d','second',1,1,1,NULL);
    INSERT INTO link_usage_limits VALUES('active',1,0,1,1)`;
  edit(initial);
  const source = new DatabaseSync(paths[0]);
  try {
    source.exec(initial);
    run();
    source.exec(`
      INSERT INTO public_urls VALUES('c','active','d','deleted-alias',0,0,2,3);
      UPDATE link_usage_limits SET used_count=1;
      UPDATE links SET retained_usage_count=4 WHERE id='unlimited'`);
    run('mismatch in link_usage_limits, links, public_urls');
  } finally { source.close(); }
});

test('matching Core copies must each retain one primary per link, including deleted links', t=>{
  const {paths,edit,run} = fixture(t);
  const source = new DatabaseSync(paths[0]);
  try {
    const seed = `
      INSERT INTO domains VALUES('d','short.test','active',1,1,1,1);
      INSERT INTO links(id,destination_url,title,status,redirect_status,is_favorite,query_policy,revision,
                        created_at,updated_at,deleted_at,deleted_from_status)
        VALUES('active','https://one.test/','a','active',302,0,'discard',1,1,1,NULL,NULL),
              ('paused','https://two.test/','b','paused',302,0,'discard',1,1,1,NULL,NULL),
              ('deleted','https://three.test/','c','deleted',302,0,'discard',2,1,2,2,'active');
      INSERT INTO public_urls VALUES('alias','active','d','other',0,1,1,NULL),
        ('retired','deleted','d','retired',0,0,1,2)`;
    source.exec(seed);
    edit(seed);
    run('invalid primary URL reservations (affected links=3)');

    const live = `INSERT INTO public_urls VALUES('a','active','d','one',1,1,1,NULL),
      ('b','paused','d','two',1,1,1,NULL)`;
    source.exec(live);
    run('mismatch in public_urls');
    edit(live);
    run('invalid primary URL reservations (affected links=1)');

    const tombstone = "INSERT INTO public_urls VALUES('c','deleted','d','three',1,0,1,2)";
    source.exec(tombstone);
    edit(tombstone);
    run();

    // Identical files with schema-valid rows can still disagree with the
    // product's delete/restore contract. Neither file may authorize reopening.
    const inconsistent = `UPDATE public_urls SET enabled=0 WHERE id='b';
      UPDATE public_urls SET deleted_at=3 WHERE id='c'`;
    source.exec(inconsistent);
    edit(inconsistent);
    run('invalid primary URL reservations (affected links=2)');

    const enabledTombstone = "UPDATE public_urls SET enabled=1,deleted_at=NULL WHERE id='c'";
    source.exec(enabledTombstone);
    edit(enabledTombstone);
    run('invalid primary URL reservations (affected links=2)');
  } finally { source.close(); }
});

test('Analytics snapshots require their own schema and preserve sampling and checkpoint state', t=>{
  const {paths,run} = fixture(t);
  const files = paths.map(path => path+'-analytics');
  const migrations = new URL('../../analytics-db/migrations/', import.meta.url);
  for (const file of files) {
    const db = new DatabaseSync(file);
    try {
      for (const migration of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
        db.exec(readFileSync(new URL(migration,migrations),'utf8'));
      }
      db.exec(`
        INSERT INTO analytics_rollup_runs VALUES('run',1,2,'partial',1,2);
        INSERT INTO analytics_quality VALUES('2026-12-28','partial',1,2,'run');
        INSERT INTO analytics_checkpoints VALUES('local',2)`);
    } finally { db.close(); }
  }
  run('schema mismatch', files);
  run('schema mismatch', ['--analytics',paths[0],files[1]]);
  run(null, ['--analytics',...files]);
  const restored = new DatabaseSync(files[1]);
  try {
    restored.exec(`UPDATE analytics_quality SET sampling_detected=NULL;
      UPDATE analytics_checkpoints SET last_completed_at=1`);
  } finally { restored.close(); }
  run('mismatch in analytics_checkpoints, analytics_quality', ['--analytics',...files]);
});

test('a second name for the same file or missing snapshot is never accepted', t=>{
  const {paths,run} = fixture(t);
  const alias = paths[0]+'-alias';
  run('Core recovery comparison unavailable',[paths[0],alias]);
  linkSync(paths[0],alias);
  run('expected distinct files',[paths[0],alias]);
});

test('the encrypted drill restores only its synthetic pair and leaves no snapshots', t=>{
  const dir = mkdtempSync(join(tmpdir(), 'drill-check-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const run = (...args) => spawnSync(process.execPath, ['--no-warnings',drill,...args], {
    encoding:'utf8', cwd:dir, env:{ TMPDIR:dir, TEMP:dir, TMP:dir },
  });
  const invalid = run(join(dir,'private-marker'));
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr, 'Synthetic drill takes no arguments\n');
  assert.equal(invalid.stdout, '');
  const success = run();
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /^Synthetic Core \(10000 links\) and Analytics restored\./);
  const lines = success.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 2);
  const report = JSON.parse(lines[1]);
  const version = path => readdirSync(path).filter(name => name.endsWith('.sql')).sort().at(-1).slice(0, 4);
  assert.equal(new Date(report.startedAt).toISOString(), report.startedAt);
  assert.ok(Number.isSafeInteger(report.elapsedMs) && report.elapsedMs >= 0);
  assert.deepEqual(report, {
    synthetic:true, startedAt:report.startedAt, elapsedMs:report.elapsedMs, failedStage:null, cleanup:'complete',
    migrations:{ core:version(root), analytics:version(new URL('../../analytics-db/migrations/', import.meta.url)) },
  });
  assert.equal(success.stderr, '');
  assert.deepEqual(readdirSync(dir), []);
});

test('a synthetic drill that cannot load migrations reports the stage and cleans up without leaking paths', t=>{
  const dir = mkdtempSync(join(tmpdir(), 'private-marker-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  // Isolate the scripts from migrations to exercise a real failure after setup.
  const isolated = mkdtempSync(join(dir, 'scripts-'));
  const command = join(isolated, 'drill-recovery.mjs');
  copyFileSync(drill, command);
  copyFileSync(checker, join(isolated, 'check-recovery.mjs'));
  const before = readdirSync(dir);
  const run = temp => spawnSync(process.execPath, ['--no-warnings', command], {
    encoding:'utf8', cwd:dir, env:{ TMPDIR:temp, TEMP:temp, TMP:temp },
  });
  for (const [temp, stage, cleanup] of [[join(dir,'absent'), 'prepare', 'not-created'], [dir, 'seal', 'complete']]) {
    const result = run(temp);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-marker|ENOENT|\.mjs|\.sql/);
    const report = JSON.parse(result.stderr);
    assert.deepEqual(report, {
      synthetic:true, startedAt:report.startedAt, elapsedMs:report.elapsedMs, failedStage:stage, cleanup, migrations:null,
    });
    assert.deepEqual(readdirSync(dir), before);
  }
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
