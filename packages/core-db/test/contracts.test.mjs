import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { CoreLinks } from '../dist/index.js';

const migrationRoot = new URL('../migrations/', import.meta.url);
function fixture(t) {
  const db = new DatabaseSync(':memory:', {enableForeignKeyConstraints:true});
  t.after(() => db.close());
  const migrations = readdirSync(migrationRoot).sort();
  for (const name of migrations) db.exec(readFileSync(new URL(name,migrationRoot), 'utf8'));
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
