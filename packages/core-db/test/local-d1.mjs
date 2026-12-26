// Manually run only with an independently verified, existing, isolated Miniflare.
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { CoreLinks } from '../dist/index.js';

const entry = process.argv[2];
if (!entry?.startsWith('/')) throw new Error('Pass the absolute path to the already installed Miniflare entry');
const { Miniflare } = await import(pathToFileURL(entry));
const mf = new Miniflare({
  modules:true,host:'127.0.0.1',port:0,cf:false,d1Persist:false,compatibilityDate:'2026-02-05',
  d1Databases:{ DB:'00000000-0000-4000-8000-000000000001' },
  script:'export default {fetch() {return new Response(null,{status:404});}}',
});
try {
  const db = await mf.getD1Database('DB');
  const s = (sql, ...args) => db.prepare(sql).bind(...args);
  const migrations = new URL('../migrations/',import.meta.url);
  for (const file of (await readdir(migrations)).sort()) {
    const sql = (await readFile(new URL(file,migrations),'utf8')).trim();
    await db.batch(sql.split(/\n(?=CREATE |ALTER TABLE )/).map(q=>s(q)));
  }
  await db.batch([
    s("INSERT INTO domains VALUES ('d1','short.test','active',1,123,123,123)"),
    s("INSERT INTO principals VALUES ('fake-owner','owner',NULL,NULL,'Fixture',1,123,NULL)"),
  ]);
  const repo=new CoreLinks(db);
  const a=idempotencyKey=>({actorId:'fake-owner',idempotencyKey});
  const input={domainId:'d1',destinationUrl:'https://target.test',slug:'sample'};
  const [x,y]=await Promise.all([repo.create(a('create'),input),repo.create(a('create'),input)]);
  assert.deepEqual(x,y);
  const del=await repo.transition(a('delete'),'delete',x.id,1);
  assert.equal(del.revision,2);
  await assert.rejects(repo.create(a('reserve'),input),{code:'slug-taken'});
  await assert.rejects(repo.transition(a('stale'),'restore',x.id,1),{code:'stale'});
  const resume=await repo.transition(a('restore'),'restore',x.id,2);
  assert.equal(resume.publicUrlId,x.publicUrlId);
  assert.equal(resume.revision,3);
  const counts=await s('SELECT (SELECT count(*) FROM links) AS links, (SELECT count(*) FROM public_urls) AS reservations, (SELECT count(*) FROM link_versions) AS history, (SELECT count(*) FROM audit_logs) AS audit, (SELECT count(*) FROM outbox_events) AS events, (SELECT count(*) FROM idempotency_keys) AS ids').first();
  assert.deepEqual(counts,{links:1,reservations:1,history:3,audit:3,events:3,ids:3});
  console.log(JSON.stringify({scope:'local Miniflare D1',results:['idempotent creation','tombstone uniqueness','stale transitions','same reservation restored','atomic version/audit/outbox counts']}));
} finally { await mf.dispose(); }
