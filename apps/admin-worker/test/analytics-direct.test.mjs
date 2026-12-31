import assert from 'node:assert/strict';
import test from 'node:test';
import redirect from '../../redirect-worker/dist/index.js';
import { replaceAnalyticsDay } from '@shoug-link/analytics-db';
import { analyticsFixture,date } from './analytics-fixture.mjs';

test('successful grants become private independent counters; delayed or failed storage cannot stop a redirect',async t=>{
  const {core,store,get,one,two}=await analyticsFixture(t);
  let release;
  const gate=new Promise(ok=>release=ok);
  let legacyWrites=0;
  const env={CORE_DB:core.binding,ANALYTICS_ENABLED:'true',ANALYTICS_DB:{...store.db,
    async batch(statements){await gate;return store.db.batch(statements);}},
    ANALYTICS_REFERRER_DOMAINS:'site.test',REDIRECT_ANALYTICS:{writeDataPoint(){legacyWrites++;}}};
  const work=[], ctx={waitUntil(task){work.push(task);}};
  const hit=(path='paper',method='GET',settings=env)=>{
    const request=new Request('https://short.test/'+path+'?private-query=private-marker',{method,headers:{
      'cf-connecting-ip':'192.0.2.18','user-agent':'iPhone Mobile Version/18.1 Safari/604 private-agent',
      referer:'https://visitor-name.site.test/private-path?visitor-id=private-marker'}});
    request.cf={country:'JP',regionCode:'01'};
    return redirect.fetch(request,settings,ctx);
  };
  const path='/links/'+one+'/analytics?from='+date(0)+'&through='+date(0)+'&hourly=true';
  const detail=async(dimension='device')=>(await get(path+'&dimension='+dimension)).json();
  const grants=await Promise.all([hit(),hit()]);
  assert.deepEqual(grants.map(g=>g.status),[302,302]);
  assert.equal(grants[0].headers.get('location'),'https://private-destination.test/secret?synthetic=yes');
  assert.equal((await hit('paper','HEAD')).status,302);
  assert.equal((await hit('missing')).status,404);
  assert.equal((await hit('paper','GET',{...env,ANALYTICS_ENABLED:'false'})).status,302);
  assert.equal(work.length,2);
  assert.equal((await detail()).daily[0].clicks,null);
  release();await Promise.all(work);
  const row=await detail();assert.equal(row.daily[0].status,'partial');
  assert.deepEqual([row.daily[0].clicks,row.daily[0].botClicks,row.daily[0].uniqueEstimate,row.daily[0].sampled],[2,0,null,false]);
  assert.deepEqual(row.hourly.filter(h=>h.clicks!==null).map(h=>h.clicks),[2]);
  assert.deepEqual(row.dimension.values,[{value:'mobile',clicks:2}]);
  assert.deepEqual((await detail('referrer')).dimension.values,[{value:'site.test',clicks:2}]);
  assert.deepEqual((await detail('country')).dimension.values,[{value:'JP',clicks:2}]);
  assert.equal(legacyWrites,0);
  assert.equal((await (await get(path.replace(one,two))).json()).daily[0].clicks,null);
  assert.doesNotMatch(JSON.stringify(store.trace),/192\.0\.2\.18|private-marker|private-path|visitor-name|private-agent|short\.test|private-destination/);
  const replacement=await replaceAnalyticsDay(store.db,{date:date(0),observedAt:Date.now(),
    coverage:'partial',samples:[]});
  assert.equal(replacement.applied,false);
  const priorCount=store.sql.prepare('SELECT COUNT(*) AS n FROM analytics_dimensions').get().n;
  store.sql.exec(`CREATE TRIGGER fail_dimension BEFORE INSERT ON analytics_dimensions
    BEGIN SELECT RAISE(ABORT,'synthetic-outage'); END`);
  assert.equal((await hit()).status,302);await work.at(-1);
  assert.equal((await detail()).daily[0].clicks,2);
  assert.equal(store.sql.prepare('SELECT COUNT(*) AS n FROM analytics_dimensions').get().n,priorCount);
  store.sql.exec('DROP TRIGGER fail_dimension');
  store.sql.exec('UPDATE analytics_direct_budget SET accepted=999');
  assert.deepEqual((await Promise.all([hit(),hit()])).map(r=>r.status),[302,302]);
  await Promise.all(work);
  assert.equal(store.sql.prepare('SELECT accepted FROM analytics_direct_budget').get().accepted,1000);
  const capped=(await detail()).daily[0];assert.equal(capped.directCapReached,true);
  assert.equal(capped.clicks,3); // only one slot was available
  assert.equal((await hit()).status,302);await work.at(-1);
  assert.equal((await detail()).daily[0].clicks,3);
});
