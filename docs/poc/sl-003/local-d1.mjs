import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const { Miniflare } = await import(pathToFileURL(process.argv[2]));

// No tokens, account configuration, remote bindings or upstream traffic.
// Uses the existing Miniflare bundled with Wrangler; no package acquisition.
const TEST_D1 = '00000000-0000-4000-8000-000000000001';
const mf = new Miniflare({
  modules: true, host: '127.0.0.1', port: 0, cf: false, d1Persist: false,
  compatibilityDate: '2026-02-05', d1Databases: { DB: TEST_D1 },
  script: "export default { fetch() { return new Response(null, {status: 404}) } }",
});
try {
  const [schema, grant, db] = await Promise.all([
    readFile(new URL('./schema.sql', import.meta.url), 'utf8'),
    readFile(new URL('./grant.sql', import.meta.url), 'utf8'),
    mf.getD1Database('DB'),
  ]);
  const s = (sql, ...params) => db.prepare(sql).bind(...params);
  // Our statements begin with unindented CREATE; leave the trigger body intact.
  await db.batch(schema.trim().split(/\n(?=CREATE )/g).map((sql) => s(sql)));
  const seedStart = performance.now();
  const series = 'WITH RECURSIVE seq(i) AS (VALUES (0) UNION ALL SELECT i+1 FROM seq WHERE i<9999)';
  const seed = await db.batch([
    s("INSERT INTO domains VALUES ('public','short.test',1),('alt','other.test',1)"),
    s(series + " INSERT INTO links SELECT CAST(i AS TEXT),1,'active',printf('https://target.test/%d',i),NULL,NULL FROM seq"),
    s(series + " INSERT INTO public_urls SELECT CAST(i AS TEXT),CAST(i AS TEXT),'public',printf('demo%05d',i),1,1,NULL FROM seq"),
    s("INSERT INTO link_versions SELECT id, revision, status FROM links"),
    s("INSERT INTO link_usage_limits VALUES ('0',10,0)"),
  ]);
  const seedElapsedMs = performance.now() - seedStart;
  const lookupSql = "SELECT l.id FROM domains d JOIN public_urls p ON p.domain_id=d.id JOIN links l ON l.id=p.link_id WHERE d.hostname=? AND p.normalized_slug=?";
  const lookup = await s(lookupSql, 'short.test', 'demo00000').all();
  assert.deepEqual(lookup.results, [{id: '0'}]);
  const totals = async () => (await s("SELECT (SELECT count(*) FROM links) AS links, (SELECT count(*) FROM public_urls) AS urls, (SELECT count(*) FROM link_versions) AS history, (SELECT count(*) FROM outbox_events) AS events").first());
  assert.deepEqual(await totals(), {links: 10000, urls: 10000, history: 10000, events: 0});
  const changed = await db.batch([
    s("UPDATE links SET revision=revision+1,status='deleted' WHERE id='1' AND revision=1 RETURNING revision"),
    s("UPDATE public_urls SET enabled=0,deleted_at=1 WHERE id='1'"),
  ]);
  assert.deepEqual(changed[0].results, [{revision:2}]);
  assert.deepEqual(await totals(), {links: 10000, urls: 10000, history: 10001, events: 1});
  const stale = await db.batch([s("UPDATE links SET revision=revision+1,status='paused' WHERE id='1' AND revision=1")]);
  assert.equal(stale[0].meta.changes, 0);
  assert.deepEqual(await totals(), {links: 10000, urls: 10000, history: 10001, events: 1});
  for (const slug of ['demo00000','demo00001']) {
    await assert.rejects(db.batch([
      s("INSERT INTO links VALUES ('conflict',1,'active','https://target.test/new',NULL,NULL)"),
      s("INSERT INTO public_urls VALUES ('conflict','conflict','public',?,1,1,NULL)", slug),
      s("INSERT INTO link_versions VALUES ('conflict',1,'active')"),
      s("INSERT INTO outbox_events VALUES ('conflict',1,'create')"),
    ]), /UNIQUE constraint failed/);
    assert.deepEqual(await totals(), {links: 10000, urls: 10000, history: 10001, events: 1});
    assert.equal(await s("SELECT id FROM links WHERE id='conflict'").first(), null);
  }
  const burstStart = performance.now();
  const fullBatch = await Promise.all(Array.from({ length: 100 }, () =>
    s(grant, '0',1,0,0,'short.test','demo00000').all()
  ));
  const elapsed = performance.now() - burstStart;
  const grants = fullBatch.flatMap(row=>row.results.map(r=>r.used_count)).toSorted((a,b)=>a-b);
  assert.deepEqual(grants, [1,2,3,4,5,6,7,8,9,10]);
  assert.deepEqual(await s("SELECT used_count FROM link_usage_limits WHERE link_id='0'").first(), {used_count:10});
  const rows = m => ({read:m.rows_read,written:m.rows_written,size:m.size_after,duration:m.duration});
  const percentiles = (ms) => ({p50:ms[Math.ceil(ms.length * .5)-1],p95:ms[Math.ceil(ms.length * .95)-1],p99:ms[Math.ceil(ms.length * .99)-1]});
  const sqlDurations = fullBatch.map(g=>g.meta.duration).toSorted((a,b)=>a-b);
  console.log(JSON.stringify({
    scope:'Miniflare/local D1 binding, not Cloudflare hosted',
    seedLinks:10000, seedElapsedMs, seedWritesLocal:seed.reduce((n, x) => n + x.meta.rows_written, 0), burst: {attempts:100,success:grants.length,noChange:90,elapsedMs:elapsed,localMetaDuration:percentiles(sqlDurations)},
    seedMeta:seed.map(x=>rows(x.meta)), lookupMeta:rows(lookup.meta), zeroRowMeta:rows(stale[0].meta),
    grantMeta:fullBatch.reduce((acc,x)=>({read:acc.read+x.meta.rows_read,written:acc.written+x.meta.rows_written}), {read:0,written:0}),
  }));
} finally {
  await mf.dispose();
}
