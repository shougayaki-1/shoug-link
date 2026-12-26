// Opt-in only. Run with a verified local Miniflare and external networking
// disabled. This temporary simulator has neither a deployed route nor a fetch client.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {CoreLinks} from '@shoug-link/core-db';
import {dispatchMetadata,readMetadata,dispatchHealth,consumeHealth} from '../dist/index.js';
import {MetadataStore} from '../dist/storage.js';

const entry=process.argv[2];
if (!entry?.startsWith('/')) throw new Error('Pass an absolute installed Miniflare entry');
const {Miniflare}=await import(pathToFileURL(entry));
const parser=await readFile(new URL('../dist/html.js',import.meta.url),'utf8');
const fixture=`<html><head>
  <title>Fallback</title><meta content="Primary &amp; text" property="og:title">
  <script>const hidden='<meta property="og:site_name" content="ignored">'</script>
  <meta property="og:site_name" content="Example">
  <meta name="description" content="Description">
  <meta property="og:image" content="https://unused.test/asset">
  </head><body><meta property="og:title" content="ignored"></body></html>`;
const mf=new Miniflare({
  modules:true,host:'127.0.0.1',port:0,cf:false,d1Persist:false,compatibilityDate:'2026-02-05',
  d1Databases:{DB:'00000000-0000-4000-8000-000000000001'},
  script:parser+'\nexport default {async fetch(){return Response.json(await extractHtml('+JSON.stringify(fixture)+'));}};',
});
try {
  const result=await mf.dispatchFetch('https://local.test/');
  assert.equal(result.status,200);
  const fields=await result.json();
  assert.deepEqual(fields,{title:'Primary & text',description:'Description',siteName:'Example'});
  const db=await mf.getD1Database('DB');
  const s=(sql,...values)=>db.prepare(sql).bind(...values);
  const directory=new URL('../../../packages/core-db/migrations/',import.meta.url);
  for(const name of (await readdir(directory)).sort()) {
    const sql=(await readFile(new URL(name,directory),'utf8')).replace(/^--.*$/gm,'').trim();
    await db.batch(sql.split(/\n(?=CREATE |ALTER TABLE )/).map(statement=>s(statement)));
  }
  await db.batch([
    s("INSERT INTO domains VALUES ('domain','short.test','active',1,123,123,123)"),
    s("INSERT INTO principals VALUES ('owner','owner',NULL,NULL,'Owner',1,123,NULL)"),
  ]);
  const repo=new CoreLinks(db);
  const item=await repo.create({actorId:'owner',idempotencyKey:'create'},
    {destinationUrl:'https://catalog.example.org/item',title:'Manual'});
  const sent=[];
  const queue={async send(notice){sent.push(notice);}};
  await Promise.all([dispatchMetadata(db,queue),dispatchMetadata(db,queue)]);
  assert.equal(sent.length,1);
  const jobs=new MetadataStore(db);
  const claims=await Promise.all([jobs.claim(sent[0].jobId),jobs.claim(sent[0].jobId)]);
  assert.equal(claims.filter(Boolean).length,1);
  const job=await jobs.target(claims.find(Boolean));
  assert.equal(await jobs.complete(job,fields),true);
  assert.equal(await jobs.complete(job,fields),false);
  assert.equal((await readMetadata(db,item.id)).title,'Manual');
  assert.equal((await s('SELECT title FROM link_metadata').first()).title,fields.title);
  console.log('Local workerd HTMLRewriter and D1 passed: extraction, competing dispatch, claim, completion, manual precedence.');
  const budget={usagePercent:20,remaining:5};
  await s("UPDATE links SET created_at=1").run();
  await Promise.all([dispatchHealth(db,queue,budget),dispatchHealth(db,queue,budget)]);
  assert.equal(sent.length,2);
  const notice=sent.at(-1);
  const messages=[];
  const message={body:notice,ack(){messages.push('ack');},retry({delaySeconds}){messages.push(delaySeconds);}};
  const sample=status=>async()=>({protectedHosts:['short.test'],responses:[new Response(null,{status})]});
  await Promise.all([consumeHealth(db,[message],sample(404),budget),consumeHealth(db,[message],sample(404),budget)]);
  assert.deepEqual(messages.sort(),[60,'ack']);
  await s("UPDATE jobs SET scheduled_at=1 WHERE id=?",notice.jobId).run();
  await consumeHealth(db,[message],sample(404),budget);
  assert.equal((await s("SELECT status FROM link_health").first()).status,'broken');
  assert.equal((await s("SELECT count(*) n FROM health_checks").first()).n,2);
  assert.equal((await s("SELECT count(*) n FROM outbox_events WHERE event_type='link.unhealthy'").first()).n,1);
  assert.equal((await s("SELECT status FROM links").first()).status,'active');
  console.log('Local D1 health passed: competing dispatch and claim, retry, history, single alert, active publication.');
  await s("INSERT INTO link_usage_limits VALUES (?,1,0,1,1)",item.id).run();
  await s("UPDATE link_health SET checked_at=1").run();
  assert.equal((await dispatchHealth(db,queue,budget)).staged,0);
  const masked=await readMetadata(db,item.id);
  assert.equal(masked.title,'Manual');
  assert.equal(masked.siteName,null);
  assert.equal((await s("SELECT used_count FROM link_usage_limits").first()).used_count,0);
  console.log('Local D1 restrictions passed: no periodic check, automatic metadata hidden, no consumption.');
} finally {await mf.dispose();}
