import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { CoreLinks } from '../dist/index.js';

const migrationRoot = new URL('../migrations/', import.meta.url);
function applyMigration(db, name) {
  db.exec(readFileSync(new URL(name, migrationRoot), 'utf8'));
}

function fixture(t, migrate = db => readdirSync(migrationRoot).sort().forEach(name => applyMigration(db, name))) {
  const db = new DatabaseSync(':memory:', {enableForeignKeyConstraints:true});
  t.after(() => db.close());
  migrate(db);
  db.exec(`INSERT INTO domains VALUES ('d1','short.test','active',1,123,123,123),
    ('d2','other.test','active',0,123,123,123),('d3','pending.test','pending',0,NULL,123,123);
    INSERT INTO principals VALUES ('fake-owner','owner',NULL,NULL,'Fixture owner',1,123,NULL),
    ('fake-other','owner',NULL,NULL,'Fixture other',1,123,NULL),('disabled','owner',NULL,NULL,'Disabled',0,123,NULL);`);
  class Stmt {
    constructor(sql, vals = []) { this.sql=sql; this.vals=vals; }
    bind(...args) { return new Stmt(this.sql, args); }
    async first() { return db.prepare(this.sql).get(...this.vals) ?? null; }
  }
  const links = new CoreLinks({
    prepare(sql) { return new Stmt(sql); },
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const rows=stmts.map(s => ({success:true,meta:{changes:db.prepare(s.sql).run(...s.vals).changes}}));
        db.exec('COMMIT');
        return rows;
      } catch(e) { db.exec('ROLLBACK'); throw e; }
    },
  });
  return {db,links};
}
const actor = (key,actorId='fake-owner') => ({actorId,idempotencyKey:key});
const sample = {domainId:'d1',destinationUrl:'https://target.test/a'};

test('upgrade preserves consumed grants and keeps delivery cursors independent of publication', t => {
  const files = readdirSync(migrationRoot).sort();
  const {db} = fixture(t, db => {
    for (const file of files.slice(0, 7)) applyMigration(db, file);
  });
  db.exec(`
    INSERT INTO links(id,destination_url,title,status,redirect_status,is_favorite,query_policy,revision,created_at,updated_at)
      VALUES ('limited','https://target.test/','existing','active',302,0,'discard',1,100,100);
    INSERT INTO link_usage_limits VALUES ('limited',10,6,0,110);
    INSERT INTO outbox_events VALUES ('published','link.create','limited','{}',100,120);
  `);
  for (const file of files.slice(7)) applyMigration(db, file);
  const limit = db.prepare(`SELECT u.max_count, COALESCE(u.used_count,l.retained_usage_count) AS used
    FROM links l LEFT JOIN link_usage_limits u ON u.link_id=l.id WHERE l.id='limited'`).get();
  assert.deepEqual({...limit}, {max_count:10, used:6});
  const event = db.prepare(`SELECT published_at, metadata_staged_at, webhook_staged_at, webhook_stage_error
    FROM outbox_events WHERE id='published'`).get();
  assert.deepEqual({...event}, {published_at:120, metadata_staged_at:null, webhook_staged_at:null, webhook_stage_error:null});
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

function counts(db) {
  return ['links','public_urls','link_versions','audit_logs','outbox_events','idempotency_keys'].map(table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n);
}
test('create generates lowercase six-character slug and UUIDv7, saving exactly one snapshot and each durable effect', async t=>{
  const {db,links}=fixture(t); const link=await links.create(actor('create'),sample);
  assert.match(link.slug,/^[a-z0-9]{6}$/); assert.match(link.id,/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(counts(db),[1,1,1,1,1,1]);
  const snapshot=JSON.parse(db.prepare('SELECT snapshot_json AS snapshot FROM link_versions').get().snapshot);
  assert.equal(snapshot.destinationUrl,sample.destinationUrl); assert.equal(snapshot.slug,link.slug);
  assert.doesNotMatch(db.prepare('SELECT payload_json AS value FROM outbox_events').get().value,/target\.test/);
});
test('conflicting slug rolls back all rows, case canonicalizes and domain namespace is separate', async t=>{
  const {db,links}=fixture(t); const first = await links.create(actor('x'),{...sample,slug:'Test-ID'});
  assert.equal(first.slug,'test-id');
  await assert.rejects(links.create(actor('y'),{...sample,slug:'TEST-id'}),{code:'slug-taken'});
  assert.deepEqual(counts(db),[1,1,1,1,1,1]);
  await links.create(actor('z'),{...sample,domainId:'d2',slug:'TEST-id'});
  assert.deepEqual(counts(db),[2,2,2,2,2,2]);
});
test('logical deletion retains reservation, stale revision is inert, restore uses same identities',async t=>{
  const {db,links}=fixture(t);
  const base=await links.create(actor('a'),{...sample,slug:'hello'});
  const deleted=await links.transition(actor('delete'),'delete',base.id,1);
  assert.equal(deleted.status,'deleted'); assert.equal(deleted.revision,2);
  assert.throws(()=>db.exec('DELETE FROM public_urls'),/permanent/);
  assert.throws(()=>db.exec("UPDATE public_urls SET normalized_slug='other'"),/immutable/);
  await assert.rejects(links.create(actor('b'),{...sample,slug:'hello'}),{code:'slug-taken'});
  await assert.rejects(links.transition(actor('old'),'restore',base.id,1),{code:'stale'});
  assert.deepEqual(counts(db),[1,1,2,2,2,2]);
  const restored=await links.transition(actor('restore'),'restore',base.id,2);
  assert.deepEqual([restored.id,restored.publicUrlId,restored.slug,restored.revision],[base.id,base.publicUrlId,base.slug,3]);
  assert.deepEqual(counts(db),[1,1,3,3,3,3]);
  assert.deepEqual(await links.transition(actor('restore'),'restore',base.id,2),restored);
});
test('same principal key replay returns original response; changed payload conflicts; keys are scoped',async t=>{
  const {db,links}=fixture(t);
  const [a,b]=await Promise.all([links.create(actor('once'),sample),links.create(actor('once'),sample)]);
  assert.deepEqual(a,b); assert.deepEqual(counts(db),[1,1,1,1,1,1]);
  await assert.rejects(links.create(actor('once'),{...sample,title:'Changed'}),{code:'idempotency-conflict'});
  const c=await links.create(actor('once','fake-other'),sample); assert.notEqual(c.id,a.id);
  assert.deepEqual(counts(db),[2,2,2,2,2,2]);
});
test('rejected validation, paused restore, and disabled principal do not widen permissions/state', async t=>{
  const {db,links}=fixture(t);
  await assert.rejects(links.create(actor('bad'),{...sample,slug:'two/path'}),{code:'invalid-input'});
  await assert.rejects(links.create(actor('loop'),{...sample,destinationUrl:'https://short.test./'}),{code:'invalid-input'});
  await assert.rejects(links.create(actor('pending'),{...sample,domainId:'d3'}),{code:'ineligible'});
  await assert.rejects(links.create(actor('disabled','disabled'),sample),{code:'ineligible'});
  assert.deepEqual(counts(db),[0,0,0,0,0,0]);
  const one=await links.create(actor('a'),sample);
  db.exec("UPDATE links SET status='paused'");
  await links.transition(actor('delete'),'delete',one.id,1);
  db.exec("UPDATE domains SET status='disabled' WHERE id='d1'");
  await assert.rejects(links.transition(actor('blocked'),'restore',one.id,2),{code:'stale'});
  db.exec("UPDATE domains SET status='active' WHERE id='d1'");
  const restored=await links.transition(actor('restore'),'restore',one.id,2);
  assert.equal(restored.status,'paused');
});
test('later outbox error rolls back reservation, history and audit rather than leaving a partial create',async t=>{
  const {db,links}=fixture(t);
  db.exec("CREATE TRIGGER fixture_no_events BEFORE INSERT ON outbox_events BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
  await assert.rejects(links.create(actor('fail'),sample),/fixture failure/);
  assert.deepEqual(counts(db),[0,0,0,0,0,0]);
});


test('staged migrations preserve existing identity, URL reservation and history before adding restore effects', async t => {
  const linkId = '00000000-0000-7000-8000-000000000001';
  const urlId = '00000000-0000-7000-8000-000000000002';
  const originalVersions = [
    { version: 1, snapshot_json: '{"status":"active","slug":"before-effects"}' },
    { version: 2, snapshot_json: '{"status":"deleted","slug":"before-effects"}' },
  ];
  let beforeEffects;
  const savedState = db => ({
    domain: db.prepare("SELECT * FROM domains WHERE id='upgrade-domain'").get(),
    principal: db.prepare("SELECT * FROM principals WHERE id='upgrade-owner'").get(),
    link: db.prepare('SELECT * FROM links WHERE id=?').get(linkId),
    reservation: db.prepare('SELECT * FROM public_urls WHERE id=?').get(urlId),
    history: db.prepare('SELECT * FROM link_versions WHERE link_id=? ORDER BY version').all(linkId),
  });
  const { db, links } = fixture(t, db => {
    applyMigration(db, '0001_identity.sql');
    db.exec(`INSERT INTO domains VALUES ('upgrade-domain','upgrade.test','active',0,101,101,101);
      INSERT INTO principals VALUES ('upgrade-owner','owner',NULL,NULL,'Upgrade fixture',1,101,NULL);`);
    const identity = () => ({
      domain: db.prepare("SELECT * FROM domains WHERE id='upgrade-domain'").get(),
      principal: db.prepare("SELECT * FROM principals WHERE id='upgrade-owner'").get(),
    });
    const beforeLinks = identity();
    applyMigration(db, '0002_links.sql');
    assert.deepEqual(identity(), beforeLinks);
    db.prepare(`INSERT INTO links
      (id,destination_url,title,status,redirect_status,is_favorite,query_policy,revision,created_at,updated_at,deleted_at,deleted_from_status)
      VALUES (?, 'https://target.test/existing', 'Before effects', 'deleted', 302, 0, 'discard', 2, 101, 202, 202, 'active')`).run(linkId);
    db.prepare(`INSERT INTO public_urls (id,link_id,domain_id,normalized_slug,is_primary,enabled,created_at,deleted_at)
      VALUES (?, ?, 'upgrade-domain', 'before-effects', 1, 0, 101, 202)`).run(urlId, linkId);
    const history = db.prepare(`INSERT INTO link_versions
      (id,link_id,version,snapshot_json,schema_version,change_type,change_summary,actor_id,created_at)
      VALUES (?, ?, ?, ?, 1, ?, 'Synthetic pre-upgrade', 'upgrade-owner', ?)`);
    for (const row of originalVersions) {
      history.run(`00000000-0000-7000-8000-00000000000${row.version + 2}`, linkId, row.version,
        row.snapshot_json, row.version === 1 ? 'create' : 'delete', row.version * 101);
    }
    beforeEffects = savedState(db);
    applyMigration(db, '0003_effects.sql');
  });

  assert.deepEqual(savedState(db), beforeEffects);
  assert.deepEqual(counts(db), [1, 1, 2, 0, 0, 0]);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  applyMigration(db, '0004_principal_permissions.sql');
  assert.deepEqual(savedState(db), beforeEffects);
  applyMigration(db, '0005_classification.sql');
  const upgraded = savedState(db);
  assert.equal(upgraded.link.folder_id, null);
  assert.deepEqual({...upgraded,link:{...upgraded.link}}, {
    ...beforeEffects,link:{...beforeEffects.link,folder_id:null},
  });
  assert.deepEqual(db.prepare('SELECT * FROM link_tags').all(), []);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  for (const file of readdirSync(migrationRoot).sort().filter(name => name > '0005_classification.sql')) {
    applyMigration(db, file);
  }
  const withRetention = savedState(db);
  assert.deepEqual({ ...withRetention, link: { ...withRetention.link } }, {
    ...upgraded, link: { ...upgraded.link, retained_usage_count: 0 },
  });
  assert.deepEqual(db.prepare('SELECT * FROM link_usage_limits').all(), []);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(db.prepare('SELECT * FROM redirect_rules').all(),[]);
  const scope = actor('restore-after-upgrade', 'upgrade-owner');
  const restored = await links.transition(scope, 'restore', linkId, 2);
  assert.deepEqual(
    [restored.id, restored.publicUrlId, restored.domainId, restored.slug, restored.revision, restored.status],
    [linkId, urlId, 'upgrade-domain', 'before-effects', 3, 'active'],
  );
  assert.deepEqual(savedState(db).history.slice(0, 2), beforeEffects.history);
  assert.deepEqual(savedState(db).history.map(row => [row.version, row.change_type]), [
    [1, 'create'], [2, 'delete'], [3, 'restore'],
  ]);
  assert.equal(savedState(db).reservation.enabled, 1);
  assert.equal(savedState(db).reservation.deleted_at, null);
  assert.deepEqual(await links.transition(scope, 'restore', linkId, 2), restored);
  assert.deepEqual(counts(db), [1, 1, 3, 1, 1, 1]);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
