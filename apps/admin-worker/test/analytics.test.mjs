import assert from 'node:assert/strict';
import test from 'node:test';
import {dimensions} from '@shoug-link/analytics-db';
import {analyticsDimension} from '@shoug-link/admin-contract/analytics';
import {createInternalAdminApi,openapi} from '../dist/index.js';
import {signed,config,getKey,primary} from './fixture.mjs';
import {analyticsFixture,date,period} from './analytics-fixture.mjs';

const overview='/analytics/overview'+period;
const top='/analytics/top-links'+period;
async function body(response,status=200) {
  assert.equal(response.status,status);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const data=await response.json();
  assert.doesNotMatch(JSON.stringify(data),/private-destination|synthetic|secret|SELECT|db-failure/);
  if (status!==200) {
    assert.equal(response.headers.get('content-type'),'application/problem+json');
    assert.equal(data.status,status);
    assert.equal('daily' in data,false);
  }
  return data;
}

test('signed OAuth reads bounded estimates, quality, safe dimension projections and link ranking',async t=>{
  const {get,one,two}=await analyticsFixture(t);
  const report=await body(await get(overview+'&dimension=country&hourly=true'));
  assert.equal(report.timeZone,'Asia/Tokyo');
  assert.deepEqual(report.daily.map(day=>day.clicks),[7,null,null,1,0,null,null]);
  assert.equal(report.daily[0].botClicks,2);
  assert.equal(report.daily[0].sampled,true);
  assert.deepEqual(report.dimension.values,[{value:'JP',clicks:6},{value:'DE',clicks:2}]);
  assert.equal(report.hourly.length,7*24);
  assert.equal(report.hourly[0].clicks,7);
  assert.equal(report.hourly[1].clicks,null);
  const quality=await body(await get('/analytics/quality'+period));
  assert.deepEqual(quality.daily.map(row=>row.status),['complete','missing','unrecorded','partial','complete','unrecorded','unrecorded']);
  assert.ok(quality.daily.every(row=>!('clicks' in row)));
  const series=await body(await get('/analytics/timeseries'+period));
  assert.deepEqual(series.daily,report.daily);
  assert.equal(series.dimension,null);
  const ranked=await body(await get(top));
  assert.deepEqual(ranked.links,[{id:one,slug:'paper',clicks:6},{id:two,slug:'slides',clicks:2}]);
  assert.deepEqual(ranked.daily,quality.daily);
  const detail=await body(await get('/links/'+two+'/analytics'+period));
  assert.deepEqual(detail.link,{id:two,slug:'slides'});
  assert.deepEqual(detail.daily.map(day=>day.clicks),[2,null,null,null,0,null,null]);
  assert.deepEqual(analyticsDimension.options,dimensions);
  for (const name of dimensions) {
    const view=await body(await get('/analytics/dimensions'+period+'&dimension='+name));
    assert.equal(view.dimension.name,name);
    assert.equal(view.dimension.values.reduce((n,r)=>n+r.clicks,0),8);
  }
  for (const route of Object.keys(openapi.paths).filter(path=>path.includes('analytics'))) {
    const operation=openapi.paths[route].get;
    assert.ok(operation.parameters.some(p=>p.name==='through' && p.required));
    assert.ok(operation.responses['403'] && operation.responses['503']);
    assert.equal(operation.responses['200'].content['application/json'].schema.additionalProperties,false);
  }
});

test('denied sessions, disabled service and missing links never attempt an analytics read',async t=>{
  const {get,one,core,store}=await analyticsFixture(t);
  assert.equal((await body(await core.get(overview),503)).code,'analytics_unavailable');
  await body(await get(overview,await signed({audience:'b'.repeat(64)})),401);
  await body(await get(overview,await signed({expires:'0s'})),401);
  await body(await get('/links/'+primary+'/analytics'+period),404);
  await body(await get('/links/invalid/analytics'+period),404);
  core.db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await body(await get(top),403);
  await body(await get('/links/'+one+'/analytics'+period),403);
  assert.equal(store.trace.length,0);
  await body(await get(overview));
  core.db.exec("DELETE FROM principal_permissions WHERE permission='analytics:read'");
  await body(await get(overview),403);
  await body(await core.get(overview),403);
  assert.equal(store.trace.length,1);
});

test('revocation during cross-DB wait suppresses the entire response, including link metadata',async t=>{
  for (const permission of ['analytics:read','links:read']) {
    const {get,core,store}=await analyticsFixture(t);
    const batch=store.db.batch;
    store.db.batch=async statements=>{
      const result=await batch(statements);
      core.db.prepare('DELETE FROM principal_permissions WHERE permission=?').run(permission);
      return result;
    };
    const result=await body(await get(top),403);
    assert.equal(result.code,'analytics_read_denied');
    assert.equal(store.trace.length,1);
    assert.doesNotMatch(JSON.stringify(result),/paper|slides/);
  }
});

test('reject malformed, duplicate and excessive queries without querying Analytics D1',async t=>{
  const {get,store}=await analyticsFixture(t);
  for (const path of [
    '/analytics/overview',overview+'&from='+date(-7),overview+'&folder=x',overview+'&hourly=yes',
    overview+'&dimension=ip','/analytics/overview?from=2025-02-30&through=2025-03-01',
    '/analytics/overview?from='+date(-2)+'&through='+date(-3),
    '/analytics/overview?from='+date(-1)+'&through='+date(1),
    '/analytics/overview?from='+date(-367)+'&through='+date(-1),
    '/analytics/timeseries?from='+date(-91)+'&through='+date(-2)+'&hourly=true',
    '/analytics/dimensions'+period,top+'&dimension=region','/analytics/quality'+period+'&hourly=true',
  ]) {
    assert.equal((await body(await get(path),400)).code,'invalid_analytics_query');
  }
  assert.equal(store.trace.length,0);
});

test('storage outages and corrupt dimensions do not expose raw errors or unsafe values',async t=>{
  const {get,store}=await analyticsFixture(t);
  store.sql.exec("UPDATE analytics_dimensions SET value='https://private-destination.test/secret' WHERE dimension='referrer'");
  await body(await get(overview+'&dimension=referrer'),503);
  store.db.batch=async()=>{throw Error('synthetic db-failure');};
  await body(await get(overview),503);
});

test('internal queries require a matching Access cookie on the web audience and strict GET routes',async t=>{
  const {one,core,store}=await analyticsFixture(t);
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const api=createInternalAdminApi(web,core.binding,'a'.repeat(64),getKey,store.db);
  const headers={'Sec-Fetch-Site':'same-origin','X-Shoug-Web':'1','Cf-Access-Jwt-Assertion':jwt,Cookie:'CF_Authorization='+jwt};
  const request=(path,extra={},method='GET')=>api.request(web.origin+'/internal/api'+path,{method,headers:{...headers,...extra}});
  await body(await request(overview,{Cookie:''}),403);
  await body(await request(overview,{'Sec-Fetch-Site':'cross-site'}),403);
  await body(await request(overview,{Authorization:'Bearer synthetic'}),403);
  await body(await request(overview,{},'POST'),404);
  await body(await request('/analytics/invalid'+period),404);
  await body(await request(overview));
  await body(await request('/links/'+one+'/analytics'+period));
  assert.equal(store.trace.length,2);
});
