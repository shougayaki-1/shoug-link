// Local rehearsal only. No input database, persistent key, or restore destination.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { applyMigrations, compareSnapshots } from './check-recovery.mjs';

const streams = ['core', 'analytics'];
const synthetic = {
  core: `
    INSERT INTO domains VALUES('domain','short.test','active',1,1,1,1);
    WITH RECURSIVE fixture(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM fixture WHERE n<10000)
    INSERT INTO links(id,destination_url,title,status,redirect_status,is_favorite,query_policy,revision,created_at,updated_at)
      SELECT n,'https://destination.test/'||n,'合成リンク '||n,'active',302,0,'discard',1,1,1 FROM fixture;
    INSERT INTO public_urls SELECT 'url-'||id,id,'domain',printf('s%05d',id),1,1,1,NULL FROM links;
    INSERT INTO public_urls VALUES('alias','1','domain','retired',0,0,1,2);
    UPDATE links SET status='paused' WHERE id='4';
    UPDATE links SET status='deleted',deleted_at=2,deleted_from_status='paused' WHERE id='5';
    UPDATE public_urls SET enabled=0,deleted_at=2 WHERE link_id='5';
    INSERT INTO principals VALUES('owner','owner',NULL,NULL,'Synthetic Owner',1,1,NULL);
    UPDATE links SET title='After edit',revision=2,updated_at=2 WHERE id='6';
    INSERT INTO link_versions VALUES
      ('v1','6',1,'{"title":"Before edit"}',1,'create','created','owner',NULL,1),
      ('v2','6',2,'{"title":"After edit"}',1,'edit','renamed','owner',NULL,2);
    INSERT INTO audit_logs VALUES('audit','owner','link.update','6','success','request',2);
    INSERT INTO idempotency_keys VALUES('owner','link.update','retry-once','fixture','{"revision":2}',86400002);
    INSERT INTO link_usage_limits VALUES('1',1,1,1,2), ('2',5,3,0,2);
    UPDATE links SET retained_usage_count=8 WHERE id='3';
    INSERT INTO outbox_events(rowid,id,event_type,resource_id,payload_json,created_at)
      VALUES(5,'first','link.create','1','{}',1), (9,'second','link.create','2','{}',1);`,
  analytics: `
    INSERT INTO analytics_rollup_runs VALUES('run',1798383600000,1798470000000,'partial',1798470000000,1798470001000);
    INSERT INTO analytics_quality VALUES('2026-12-28','partial',1,1798470000000,'run');
    INSERT INTO analytics_checkpoints VALUES('fixture',1798383600000);
    INSERT INTO analytics_daily VALUES('2026-12-28','1',2,0,NULL);
    INSERT INTO analytics_hourly VALUES(1798383600000,'1',2,0);
    INSERT INTO analytics_dimensions VALUES('2026-12-28','device','1','mobile',2);`,
};

const digest = data => createHash('sha256').update(data).digest('hex');
const newKey = () => crypto.subtle.generateKey({ name:'AES-GCM', length:256 }, false, ['encrypt','decrypt']);
const writeOnce = (path, data) => writeFileSync(path, data, { flag:'wx', mode:0o600 });

async function snapshot(dir, stream) {
  const db = new DatabaseSync(join(dir, stream));
  const path = join(dir, stream + '.snapshot');
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
    const migration = applyMigrations(db, stream);
    db.exec(synthetic[stream]);
    // The last committed writes are still in WAL. Copy through SQLite.
    assert.ok(statSync(join(dir, stream + '-wal')).size > 32);
    await backup(db, path);
    const bytes = readFileSync(path);
    return { bytes, metadata:{ migration, size:bytes.length, sha256:digest(bytes) } };
  } finally { db.close(); }
}

function params(stream, manifest, iv) {
  return {
    name:'AES-GCM', iv, tagLength:128,
    additionalData:Buffer.concat([Buffer.from(stream + '\n'), manifest]),
  };
}

async function seal(dir, key, generation) {
  const records = {};
  const metadata = { version:1, generation, capturedAt:new Date().toISOString() };
  for (const stream of streams) {
    const { bytes, metadata:entry } = await snapshot(dir, stream);
    metadata[stream] = entry;
    records[stream] = bytes;
  }
  const manifest = Buffer.from(JSON.stringify(metadata));
  for (const [index, stream] of streams.entries()) {
    const iv = Buffer.concat([Buffer.from([index]), randomBytes(11)]);
    const ciphertext = await crypto.subtle.encrypt(params(stream, manifest, iv), key, records[stream]);
    writeOnce(join(dir, 'sealed', stream), Buffer.concat([iv, Buffer.from(ciphertext)]));
  }
  writeOnce(join(dir, 'sealed', 'manifest.json'), manifest);
  return Object.fromEntries(streams.map(stream => [stream, metadata[stream].migration.slice(0, 4)]));
}

async function openPair(key, generation, manifest, records) {
  // Authenticate both streams before writing either restored file.
  const pair = {};
  for (const stream of streams) {
    const record = records[stream];
    const bytes = await crypto.subtle.decrypt(params(stream, manifest, record.subarray(0,12)), key, record.subarray(12));
    pair[stream] = Buffer.from(bytes);
  }
  const metadata = JSON.parse(manifest.toString('utf8'));
  if (metadata.version !== 1 || metadata.generation !== generation) throw Error('Unexpected generation');
  for (const stream of streams) {
    assert.equal(pair[stream].length, metadata[stream].size);
    assert.equal(digest(pair[stream]), metadata[stream].sha256);
  }
  return pair;
}

async function verify(dir, key, generation) {
  const manifest = readFileSync(join(dir, 'sealed', 'manifest.json'));
  const records = Object.fromEntries(streams.map(stream => [stream, readFileSync(join(dir, 'sealed', stream))]));
  const damaged = Buffer.from(records.analytics);
  damaged[12] ^= 1;
  const wrongKey = await newKey();
  const authenticationFailure = { name:'OperationError' };
  await assert.rejects(openPair(wrongKey, generation, manifest, records), authenticationFailure);
  await assert.rejects(openPair(key, generation, manifest, {...records, analytics:damaged}), authenticationFailure);
  await assert.rejects(openPair(key, generation, manifest, {...records, core:records.analytics}), authenticationFailure);
  await assert.rejects(openPair(key, generation, Buffer.concat([manifest,Buffer.from(' ')]), records), authenticationFailure);
  await assert.rejects(openPair(key, randomUUID(), manifest, records), /Unexpected generation/);

  const pair = await openPair(key, generation, manifest, records);
  for (const stream of streams) {
    const restored = join(dir, 'restored', stream);
    writeOnce(restored, pair[stream]);
    assert.equal(compareSnapshots(stream, join(dir, stream), restored), undefined);
  }
}

function checkReservationsAndGrants(dir) {
  const restored = join(dir, 'restored', 'core');
  const db = new DatabaseSync(restored);
  try {
    assert.equal(db.prepare('SELECT count(*) AS total FROM links').get().total, 10000);
    // Read the renamed title and its earlier version from the restored copy;
    // both the owner audit and the matching retry receipt must still exist.
    const state = db.prepare(`SELECT l.title,v.snapshot_json AS previous_title,k.response_json AS receipt
      FROM links l JOIN link_versions v ON v.link_id=l.id AND v.version=1
      JOIN audit_logs a ON a.resource_id=l.id AND a.action='link.update'
      JOIN idempotency_keys k ON k.principal_id=a.actor_id AND k.operation=a.action AND k.key='retry-once'
      WHERE l.id='6' AND l.revision=2`).get();
    assert.equal(state?.title, 'After edit');
    assert.equal(JSON.parse(state.previous_title).title, 'Before edit');
    assert.equal(JSON.parse(state.receipt).revision, 2);
    assert.throws(() => db.exec("INSERT INTO public_urls VALUES('reuse','2','domain','s00005',0,1,3,NULL)"),
      /UNIQUE constraint failed: public_urls.domain_id, public_urls.normalized_slug/);
    assert.throws(() => db.exec("INSERT INTO public_urls VALUES('extra','2','domain','retired',0,1,3,NULL)"),
      /UNIQUE constraint failed: public_urls.domain_id, public_urls.normalized_slug/);
    assert.equal(db.prepare(`UPDATE link_usage_limits SET used_count=used_count+1
      WHERE link_id='1' AND used_count<max_count`).run().changes, 0);
    assert.equal(db.prepare('SELECT count(*) AS pending FROM outbox_events WHERE created_at=1 AND rowid>5').get().pending, 1);
  } finally { db.close(); }

  // An exact restore can still predate accepted grants and permanent reservations.
  const latest = join(dir, 'core');
  const evidence = new DatabaseSync(latest);
  try {
    evidence.exec(`INSERT INTO public_urls VALUES('new-alias','2','domain','later',0,1,3,NULL);
      UPDATE link_usage_limits SET used_count=4 WHERE link_id='2';
      UPDATE links SET retained_usage_count=9 WHERE id='3'`);
  } finally { evidence.close(); }
  assert.equal(compareSnapshots('core', latest, restored), 'mismatch in link_usage_limits, links, public_urls');
}

async function drill() {
  const started = performance.now();
  const report = {
    synthetic:true, startedAt:new Date().toISOString(), migrations:null, failedStage:null, cleanup:'not-created',
  };
  let stage = 'prepare';
  let dir;
  try {
    dir = mkdtempSync(join(tmpdir(), 'shoug-link-drill-'));
    mkdirSync(join(dir, 'sealed'));
    mkdirSync(join(dir, 'restored'));
    const key = await newKey();
    const generation = randomUUID();
    stage = 'seal';
    const migrations = await seal(dir, key, generation);
    stage = 'verify';
    await verify(dir, key, generation);
    report.migrations = migrations;
    stage = 'reconcile';
    checkReservationsAndGrants(dir);
  } catch {
    // Exceptions may contain file paths or comparison details. Report only the stage.
    report.failedStage = stage;
  } finally {
    if (dir) {
      try {
        rmSync(dir, { recursive:true, force:true });
        report.cleanup = 'complete';
      } catch {
        report.cleanup = 'failed';
        report.failedStage ??= 'cleanup';
      }
    }
  }
  report.elapsedMs = Math.round(performance.now() - started);
  return report;
}

if (import.meta.main) {
  if (process.argv.length !== 2) {
    console.error('Synthetic drill takes no arguments');
    process.exitCode = 1;
  } else {
    const report = await drill();
    if (report.failedStage) {
      console.error(JSON.stringify(report));
      process.exitCode = 1;
    } else {
      console.log('Synthetic Core (10000 links) and Analytics restored. Wrong key, damaged or mixed pair, and stale recovery detected.');
      console.log(JSON.stringify(report));
    }
  }
}
