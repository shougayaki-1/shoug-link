import assert from 'node:assert/strict';
import {replaceAnalyticsDay} from '@shoug-link/analytics-db';
import {fixture} from '../../../packages/analytics-db/test/fixture.mjs';
import {setup,config,primary,secondary,getKey,hostname,assertion} from './fixture.mjs';
import {createExternalAdminApi} from '../dist/index.js';

const day=86_400_000;
const offset=9*3_600_000;
const start=Math.floor((Date.now()+offset)/day)*day-offset;
export const date=n=>new Date(start+offset+n*day).toISOString().slice(0,10);
export const period='?from='+date(-7)+'&through='+date(-1);

export async function analyticsFixture(t) {
  const core=setup(t,{permissions:['links:read','links:create','analytics:read']});
  const store=fixture(t);
  const create=async slug=>{
    const response=await core.post({slug,destinationUrl:'https://private-destination.test/secret?synthetic=yes'},
      {'Idempotency-Key':slug});
    assert.equal(response.status,201);
    return (await response.json()).id;
  };
  const one=await create('paper');
  const two=await create('slides');
  const point=(id,n,weight,country='JP',bot='unknown')=>({
    indexes:[id],timestampMs:start+n*day+1_800_000,sampleInterval:weight,
    blobs:[primary,secondary,country,country==='JP'?'JP-13':'DE-BE','ios','safari','mobile',
      'site.test','unknown','unknown',bot,'1'],doubles:[1,5,302,3],
  });
  for(const [n,coverage,samples] of [
    [-7,'complete',[point(one,-7,5),point(two,-7,2,'DE','likely')]],
    [-6,'missing',[]],
    [-4,'partial',[point(one,-4,1)]],
    [-3,'complete',[]],
  ]) {
    await replaceAnalyticsDay(store.db,{date:date(n),observedAt:start+(n+1)*day,coverage,samples,
      allowedReferrerDomains:['site.test']});
  }
  store.trace.length=0;
  const app=createExternalAdminApi(config,core.binding,getKey,store.db);
  const get=(path,jwt=assertion)=>app.request(hostname+path,{headers:{
    authorization:'Bearer synthetic.token','cf-access-jwt-assertion':jwt}});
  return {core,store,app,get,one,two};
}
