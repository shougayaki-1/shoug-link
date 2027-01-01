import assert from 'node:assert/strict';
import test from 'node:test';
import {z} from 'zod';
import {replaceAnalyticsDay} from '@shoug-link/analytics-db';
import {analyticsToolInputs,analyticsToolOutputs,isAnalyticsTool} from '@shoug-link/admin-contract/mcp-analytics';
import {executeMcpAnalytics} from '../dist/mcp-analytics.js';
import {analyticsFixture,date,period} from './analytics-fixture.mjs';
import {actorId,config,primary,secondary} from './fixture.mjs';

const owner=()=>({issuer:config.issuer,subject:config.ownerSubject,expiresAtSeconds:Math.floor(Date.now()/1000)+900});
const days={from:date(-7),through:date(-1)};
const command=(tool,args=days)=>({tool,args});
const run=(f,tool,args=days,o=owner(),actor=actorId)=>executeMcpAnalytics(f.core.binding,f.store.db,o,actor,command(tool,args));
function success(result,tool) {
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(analyticsToolOutputs[tool].safeParse(result.data).success,true);
  assert.doesNotMatch(JSON.stringify(result),/private-destination|synthetic|secret|SELECT|db-failure/);
  return result.data;
}
function failed(result,reason) {
  assert.deepEqual(result,{ok:false,reason});
}

test('closed JST period, 90 inclusive days, link and ranking input bounds',()=>{
  const overview=analyticsToolInputs.get_analytics_overview;
  assert.equal(overview.safeParse({from:date(-89),through:date(0)}).success,true);
  for(const input of [
    {from:date(-90),through:date(0)},{from:date(-2),through:date(-3)},
    {from:date(0),through:date(1)},{from:'2024-02-30',through:'2024-03-03'},
    {...days,hourly:true},{...days,dimension:'country'},{...days,visitor:'sample'},
  ]) assert.equal(overview.safeParse(input).success,false);
  assert.equal(analyticsToolInputs.get_link_analytics.safeParse({...days,id:primary}).success,true);
  assert.equal(analyticsToolInputs.get_link_analytics.safeParse({...days,id:'not-an-id'}).success,false);
  assert.equal(analyticsToolInputs.get_top_links.safeParse({...days,limit:20}).success,true);
  assert.equal(analyticsToolInputs.get_top_links.safeParse({...days,limit:21}).success,false);
  assert.equal(analyticsToolInputs.get_top_links.safeParse({...days,limit:0}).success,false);
  assert.equal(isAnalyticsTool('get_top_links'),true);
  assert.equal(isAnalyticsTool('__proto__'),false);
  for(const schema of Object.values(analyticsToolInputs)) {
    const json=z.toJSONSchema(schema,{io:'input'});
    assert.equal(json.additionalProperties,false);
    assert.ok(json.required.includes('from')&&json.required.includes('through'));
  }
});

test('MCP projections match Web daily estimates, link quality and ranking',async t=>{
  const f=await analyticsFixture(t);
  const capHour=Date.parse(date(-4)+'T01:00:00+09:00');
  f.store.sql.prepare('INSERT INTO analytics_direct_budget(utc_day,accepted,capped_hour) VALUES(?,1000,?)')
    .run(Math.floor(capHour/86_400_000),capHour);
  const overview=success(await run(f,'get_analytics_overview'),'get_analytics_overview');
  const web=await (await f.get('/analytics/overview'+period)).json();
  assert.deepEqual(overview,web);
  assert.deepEqual(overview.daily.map(row=>row.clicks),[7,null,null,1,0,null,null]);
  assert.deepEqual(overview.daily.map(row=>row.status),['complete','missing','unrecorded','partial','complete','unrecorded','unrecorded']);
  assert.equal(overview.daily[0].sampled,true);
  assert.equal(overview.daily[1].sampled,null);
  assert.equal(overview.daily[0].botClicks,2);
  assert.equal(overview.daily[3].directCapReached,true);
  assert.ok(overview.daily.every(row=>row.uniqueEstimate===null));
  assert.equal(overview.hourly,null);
  assert.equal(overview.dimension,null);

  const detail=success(await run(f,'get_link_analytics',{...days,id:f.two}),'get_link_analytics');
  const webDetail=await (await f.get('/links/'+f.two+'/analytics'+period)).json();
  assert.deepEqual(detail,webDetail);
  assert.deepEqual(detail.link,{id:f.two,slug:'slides'});
  assert.deepEqual(detail.daily.map(row=>row.clicks),[2,null,null,null,0,null,null]);
  const ranking=success(await run(f,'get_top_links'),'get_top_links');
  assert.deepEqual(ranking,await (await f.get('/analytics/top-links'+period)).json());
  const limited=success(await run(f,'get_top_links',{...days,limit:1}),'get_top_links');
  assert.deepEqual(limited.links,[{id:f.one,slug:'paper',clicks:6}]);
  assert.deepEqual(limited.daily,ranking.daily);
  assert.equal(limited.daily[3].directCapReached,true);
  assert.equal(limited.truncated,true);
});

test('live owner and minimum permissions before analytics, including overview without link read',async t=>{
  const f=await analyticsFixture(t);
  const expired={...owner(),expiresAtSeconds:Math.floor(Date.now()/1000)};
  failed(await run(f,'get_analytics_overview',days,expired),'denied');
  failed(await run(f,'get_analytics_overview',days,owner(),'wrong-actor'),'denied');
  failed(await run(f,'get_link_analytics',{...days,id:primary}),'missing');
  failed(await run(f,'get_top_links',{...days,limit:50}),'invalid');
  failed(await executeMcpAnalytics(f.core.binding,undefined,owner(),actorId,command('get_analytics_overview')),'unavailable');
  f.core.db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  failed(await run(f,'get_link_analytics',{...days,id:f.one}),'denied');
  failed(await run(f,'get_top_links'),'denied');
  assert.equal(f.store.trace.length,0);
  success(await run(f,'get_analytics_overview'),'get_analytics_overview');
  f.core.db.exec("DELETE FROM principal_permissions WHERE permission='analytics:read'");
  failed(await run(f,'get_analytics_overview'),'denied');
  assert.equal(f.store.trace.length,1);
});

test('cross-store permission or owner revocation suppresses result after snapshot wait',async t=>{
  for(const [tool,permission] of [['get_analytics_overview','analytics:read'],['get_link_analytics','links:read'],['get_top_links','links:read']]) {
    const f=await analyticsFixture(t);
    const batch=f.store.db.batch;
    f.store.db.batch=async statements=>{
      const result=await batch(statements);
      f.core.db.prepare('DELETE FROM principal_permissions WHERE permission=?').run(permission);
      return result;
    };
    failed(await run(f,tool,tool==='get_link_analytics'?{...days,id:f.one}:days),'denied');
    assert.equal(f.store.trace.length,1);
  }
  const f=await analyticsFixture(t);
  const batch=f.store.db.batch;
  f.store.db.batch=async statements=>{
    const result=await batch(statements);
    f.core.db.prepare('UPDATE principals SET enabled=0 WHERE id=?').run(actorId);
    return result;
  };
  failed(await run(f,'get_analytics_overview'),'denied');
  // Use the wall clock, not a caller-controlled synthetic authorization bit.
  const expiring=await analyticsFixture(t);
  const cutoff=Math.floor(Date.now()/1000)+1;
  const read=expiring.store.db.batch;
  expiring.store.db.batch=async statements=>{
    const result=await read(statements);
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,cutoff*1000-Date.now())+5));
    return result;
  };
  failed(await run(expiring,'get_analytics_overview',days,{...owner(),expiresAtSeconds:cutoff}),'denied');
});

test('ranking returns at most twenty existing primary slugs and marks truncation',async t=>{
  const f=await analyticsFixture(t);
  const ids=[];
  for(let i=0;i<22;i++) {
    const response=await f.core.post({slug:'rank-fixture-'+i,destinationUrl:'https://private-destination.test/secret?synthetic=yes'},
      {'Idempotency-Key':'rank-fixture-'+i});
    assert.equal(response.status,201);
    ids.push((await response.json()).id);
  }
  // A single synthetic JST day has 22 distinct aggregate rows.
  const day=86_400_000;
  const start=Date.parse(date(-2)+'T00:00:00+09:00');
  await replaceAnalyticsDay(f.store.db,{date:date(-2),observedAt:start+day,coverage:'complete',
    samples:ids.map((id,i)=>({indexes:[id],timestampMs:start+1_800_000,sampleInterval:100-i,
      blobs:[primary,secondary,'JP','JP-13','ios','safari','mobile','unknown','unknown','unknown','unknown','1'],
      doubles:[1,5,302,3]})),allowedReferrerDomains:[]});
  const ranking=success(await run(f,'get_top_links',{from:date(-2),through:date(-2)}),'get_top_links');
  assert.equal(ranking.links.length,20);
  assert.equal(ranking.truncated,true);
  assert.deepEqual(ranking.links.map(row=>row.id),ids.slice(0,20));
});

test('malformed aggregate values and storage errors cannot leak response fields',async t=>{
  const f=await analyticsFixture(t);
  const original=f.store.db.batch;
  f.store.db.batch=async statements=>{
    const result=await original(statements);
    result[0].results[0].clicks=-1;
    return result;
  };
  failed(await run(f,'get_analytics_overview'),'unavailable');
  f.store.db.batch=async statements=>{
    const result=await original(statements);
    result.at(-2).results[0].value='https://private-destination.test/secret';
    return result;
  };
  failed(await run(f,'get_top_links'),'unavailable');
  f.store.db.batch=async()=>{throw Error('synthetic db-failure');};
  failed(await run(f,'get_analytics_overview'),'unavailable');
});
