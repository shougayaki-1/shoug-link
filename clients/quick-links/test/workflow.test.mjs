import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { authorizationUrl, browserCode, createProblem, createRequest, isDestination, notConfigured, quickLinks, raycastQuickLinks } from '../dist/index.js';
import { profile, origin, raycastRedirect } from '../dist/profile.js';
import { period, periodLabel, primaryTerm, readPage, watchPeriods } from '../dist/input.js';

const issuer = 'https://synthetic.cloudflareaccess.com';
const browser = {
  issuer, clientId:'synthetic-client', resource:origin + '/api/v1',
  redirectUri:'https://' + 'a'.repeat(32) + '.chromiumapp.org/oauth',
  authorizationEndpoint:issuer + '/authorize', tokenEndpoint:issuer + '/token', revocationEndpoint:issuer + '/revoke',
};
const metadata = profile('browser',JSON.stringify(browser));
const redirect = browser.redirectUri;
const id = '01940000-0000-7000-8000-000000000001';
const link = { id, shortUrl:'https://short.test/demo', slug:'demo', destinationUrl:'https://site.test/article?hidden=private',
  createdAt:'2026-12-01T00:00:00.000Z', revision:1, status:'active' };
const etag = '"sl-'+id+'-v1"';
const item = {...link, title:'Sample', description:'sensitive',etag,isFavorite:true};
const proof = {code:'sample.code',verifier:'A'.repeat(43)};
const challenge = verifier => createHash('sha256').update(verifier).digest('base64url');
const grant = { access_token:'oauth:sample-access', refresh_token:'sample-refresh', token_type:'bearer', expires_in:900 };
const session = () => ({ accessToken:'old', refreshToken:'rotate', expiresAt:Date.now()+900000 });
const storage = value => ({
  value, async load(){ return this.value; }, async save(next){ this.value=next; }, async clear(){ this.value=null; },
});
const create = createRequest().begin(link.destinationUrl,link.slug);

test('only the separate Raycast action can request a week, pinned to the click at the JST boundary',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2024-02-29T14:59:59.999Z')});
  const requests=[];
  const store=storage(session());
  const target={id,shortUrl:item.shortUrl};
  const signal=new AbortController().signal;
  const send=async req=>{
    requests.push(req);
    const url=new URL(req.url);
    const from=Date.parse(url.searchParams.get('from'));
    const days=[
      ['complete',false,0,0],['missing',null,null,null],['partial',true,12,0],['unrecorded',null,null,null],
      ['partial',false,null,null],['complete',true,null,null],['complete',false,8,5],
    ];
    return Response.json({timeZone:'Asia/Tokyo',link:{id,slug:item.slug},hourly:null,dimension:null,
      daily:days.map(([status,sampled,clicks,botClicks],i)=>({date:new Date(from+i*86400000).toISOString().slice(0,10),
        status,sampled,clicks,botClicks,uniqueEstimate:null}))});
  };
  const browserRun=quickLinks(metadata,store,()=>assert.fail(),send);
  const raycast=profile('raycast',JSON.stringify({...browser,redirectUri:raycastRedirect}));
  const run=raycastQuickLinks(raycast,store,()=>assert.fail(),send);
  assert.equal(browserRun.report,undefined);
  for (const execute of [browserRun,run]) {
    for (const action of [{kind:'analytics',...target},{kind:'report',...target},{kind:'list',analytics:true}])
      assert.equal((await execute(action)).kind,'error');
  }
  for (const configuration of [null,metadata])
    assert.deepEqual(await raycastQuickLinks(configuration,store,()=>assert.fail(),send).report(target,signal),
      {kind:'error',error:notConfigured});
  for (const shortUrl of [target.shortUrl+'?private',target.shortUrl.toUpperCase(),target.shortUrl+'#fragment'])
    assert.equal((await run.report({id,shortUrl},signal)).kind,'error');
  assert.equal(requests.length,0);
  const first=run.report(target,signal);
  const closed=new AbortController();
  const discarded=run.report(target,closed.signal);
  closed.abort();
  t.mock.timers.tick(1);
  const second=run.report(target,signal);
  assert.equal((await discarded).kind,'error');
  const a=await first,b=await second;
  assert.deepEqual([a.from,a.through,b.from,b.through],['2024-02-22','2024-02-28','2024-02-23','2024-02-29']);
  assert.deepEqual(a.daily.map(row=>row.clicks),[0,null,12,null,null,null,8]);
  assert.deepEqual(requests.map(req=>[req.method,req.url,req.headers.get('Authorization')]),[a,b].map(row=>
    ['GET',origin+'/api/v1/links/'+id+'/analytics?from='+row.from+'&through='+row.through,'Bearer old']));

  const controller=new AbortController();
  const popped=raycastQuickLinks(raycast,store,()=>assert.fail(),async req=>{
    controller.abort();
    return send(req);
  });
  assert.equal((await popped.report(target,controller.signal)).kind,'error');
  assert.equal(requests.at(-1).signal.aborted,true);
  const signingOut=raycastQuickLinks(raycast,store,()=>assert.fail(),async req=>{
    await store.clear();
    return send(req);
  });
  const afterLogout=await signingOut.report(target,signal);
  assert.equal(afterLogout.kind,'error');
  assert.match(afterLogout.error,/認証/);
  assert.equal(store.value,null);
});

test('Raycast reports explain refusals without echoing private responses',async ()=>{
  const p=profile('raycast',JSON.stringify({...browser,redirectUri:raycastRedirect}));
  const signal=new AbortController().signal;
  const store=storage({...session(),refreshToken:undefined});
  const statusCases=[[401,/認証/],[403,/閲覧権限/],[404,/選び直して/],[503,/設定/],[429,/しばらく/]];
  for (const [status,reason] of statusCases) {
    const run=raycastQuickLinks(p,store,()=>assert.fail(),async()=>new Response('private',{status}));
    const reply=await run.report(item,signal);
    assert.equal(reply.kind,'error');
    assert.match(reply.error,reason);
    assert.doesNotMatch(JSON.stringify(reply),/private|old|daily/);
  }
});

test('build profiles pin issuer, redirect type and staging resource, default is offline',async ()=>{
  assert.equal(profile('browser'),null);
  assert.equal(profile('raycast',JSON.stringify({...browser,redirectUri:raycastRedirect})).redirectUri,raycastRedirect);
  for(const change of [
    {clientSecret:'do-not-echo'},{issuer:'https://synthetic.cloudflareaccess.com.untrusted.test'},
    {authorizationEndpoint:issuer+'/authorize?redirect=evil'},{tokenEndpoint:browser.authorizationEndpoint},
    {tokenEndpoint:'https://private.test/token'},{revocationEndpoint:'https://private.test/token'},
    {resource:'https://example.test'},{redirectUri:raycastRedirect},{redirectUri:redirect+'?other'},
  ]) assert.throws(()=>profile('browser',JSON.stringify({...browser,...change})),{message:'Invalid public OAuth metadata'});
  assert.throws(()=>profile('raycast',JSON.stringify(browser)));
  const disabled=quickLinks(null,null,()=>assert.fail(),()=>assert.fail());
  for(const action of [create,{kind:'list'},{kind:'login'},{kind:'logout'}]) {
    assert.deepEqual(await disabled(action),{kind:'error',error:notConfigured});
  }
});

test('browser PKCE state, proof, resource, redirect and issuer are bound to a single callback',async ()=>{
  let params;
  const {code,verifier}=await browserCode(metadata,redirect,async url=>{
    params=new URL(url).searchParams;
    return redirect+'?code=synthetic&state='+params.get('state')+'&iss='+encodeURIComponent(issuer);
  });
  assert.equal(code,'synthetic');
  assert.equal(params.get('resource'),browser.resource);
  assert.equal(params.get('redirect_uri'),redirect);
  assert.equal(params.get('code_challenge_method'),'S256');
  assert.equal(params.get('code_challenge'),challenge(verifier));
  assert.match(params.get('code_challenge'),/^[a-z0-9]/i);
  assert.notEqual(params.get('state'),verifier);
  assert.equal(params.has('code_verifier'),false);
  for(const bad of [
    () => undefined, () => redirect+'?code=fake&state=other',
    valid => valid+'&state=other', valid=>valid+'&code=other', valid=>valid+'#fragment', valid=>valid+'&error=denied',
    valid=>valid.replace('/oauth?','/changed?'),valid=>valid+'&iss=other',valid=>valid.replace('/oauth?','/foo/../oauth?'),
  ]) await assert.rejects(browserCode(metadata,redirect,async url=>
    bad(redirect+'?code=synthetic&state='+new URL(url).searchParams.get('state'))));
  await assert.rejects(browserCode(metadata,redirect+'/other',async()=>assert.fail()));
  assert.throws(()=>authorizationUrl(metadata,redirect,'invalid','short'));
});

test('auth code exchange and logout never echo secrets or store a raw provider response',async ()=>{
  const store=storage();
  const calls=[];
  const run=quickLinks(metadata,store,async()=>proof,async req=>{
    calls.push([req.url,Object.fromEntries(await req.formData())]);
    assert.equal(req.method,'POST');
    assert.equal(req.credentials,'omit');
    assert.equal(req.redirect,'error');
    assert.equal(req.referrerPolicy,'no-referrer');
    assert.equal(req.cache,'no-store');
    assert.equal(req.headers.get('Authorization'),null);
    if(req.url===browser.tokenEndpoint) return Response.json({...grant,resource:browser.resource,id_token:'private'});
    return new Response(null);
  });
  const login=await run({kind:'login'});
  assert.deepEqual(login,{kind:'status',connected:true});
  assert.deepEqual(calls[0],[browser.tokenEndpoint,{client_id:browser.clientId,grant_type:'authorization_code',
    code:proof.code,code_verifier:proof.verifier,resource:browser.resource,redirect_uri:redirect}]);
  assert.equal(store.value.refreshToken,grant.refresh_token);
  assert.equal(store.value.accessToken,grant.access_token);
  assert.ok(store.value.expiresAt>Date.now());
  assert.equal('id_token' in store.value,false);
  assert.equal((await run({kind:'login'})).kind,'error');
  assert.equal((await run({kind:'logout'})).connected,false);
  assert.equal(store.value,null);
  assert.deepEqual(calls.slice(1),[['refresh_token',grant.refresh_token],['access_token',grant.access_token]].map(([token_type_hint,token])=>
    [browser.revocationEndpoint,{client_id:browser.clientId,token,token_type_hint}]));
});

test('invalid grant bodies and partial credential failures are redacted, logout can recover',async ()=>{
  for(const result of [
    ()=>new Response('sensitive login HTML'),()=>Response.json({...grant,padding:'sensitive'.repeat(4000)}),
    ()=>Response.json({...grant,resource:'https://private.test'}),()=>Response.json({...grant,token_type:'basic'}),
    ()=>Response.json({...grant,expires_in:0}),()=>Response.json({...grant,access_token:'sensitive injected\n'}),
    ...['oauth:','oauth:sensitive:token','other:token','oauth:x\n','oauth:'+'x'.repeat(8187)].map(access_token =>
      ()=>Response.json({...grant,access_token})),
    ()=>{throw new Error('sensitive');},
  ]) {
    const store=storage();
    const reply=await quickLinks(metadata,store,async()=>proof,result)({kind:'login'});
    assert.equal(reply.kind,'error');
    assert.doesNotMatch(JSON.stringify(reply),/sensitive|private|sample/);
    assert.equal(store.value,undefined);
  }
  for(const initial of [{bad:'sensitive'},session()]) {
    const store=storage(initial);
    const run=quickLinks(metadata,store,async()=>proof,async()=>new Response('sensitive',{status:503}));
    const reply=await run({kind:'logout'});
    assert.equal(store.value,null);
    assert.match(reply.warning,/失効は未確認/);
  }
});

test('a rotated token is reused on the queued operation and the original write keeps exactly one key',async ()=>{
  const store=storage(session());
  store.save=async value => { store.value={...value,expiresAt:value.expiresAt-990}; };
  const calls=[];
  const run=quickLinks(metadata,store,async()=>assert.fail(),async req=>{
    if(req.url===browser.tokenEndpoint) {
      calls.push('refresh');
      assert.deepEqual(Object.fromEntries(await req.formData()),{
        client_id:browser.clientId,grant_type:'refresh_token',refresh_token:'rotate',resource:browser.resource,
      });
      return Response.json(grant);
    }
    const url=new URL(req.url);
    assert.equal(url.origin,origin);
    assert.equal(url.pathname,'/api/v1/links');
    assert.equal(req.credentials,'omit');
    assert.equal(req.redirect,'error');
    const auth=req.headers.get('authorization');
    if(req.method==='POST') {
      const body=await req.json();
      assert.deepEqual(body,{destinationUrl:link.destinationUrl,slug:link.slug});
      calls.push([auth,req.headers.get('idempotency-key')]);
      if(auth==='Bearer old') return new Response('sensitive',{status:401});
      return Response.json(link,{status:201,headers:{ETag:etag}});
    }
    calls.push(['read',auth]);
    assert.deepEqual(Object.fromEntries(url.searchParams),{status:'active',favorite:'true',q:'例',limit:'10'});
    return Response.json({items:[item],nextCursor:'next'});
  });
  const [created,list]=await Promise.all([run(create),run({kind:'list',favorite:true,q:'例'})]);
  assert.deepEqual(created,{kind:'created',shortUrl:link.shortUrl});
  assert.deepEqual(list,{kind:'list',items:[{title:'Sample',site:'site.test',id,shortUrl:link.shortUrl,favorite:true,periodUnknown:true}],cursor:'next'});
  assert.deepEqual(calls,[['Bearer old',create.key],'refresh',['Bearer oauth:sample-access',create.key],['read','Bearer oauth:sample-access']]);
  assert.equal(store.value.refreshToken,grant.refresh_token);
  assert.doesNotMatch(JSON.stringify([created,list]),/private|sensitive|sample-access/);
});

test('a preemptive refresh followed by 401 does not rotate twice and logout cannot race renewal',async ()=>{
  const store=storage({...session(),expiresAt:Date.now()-1000});
  const paths=[];
  const run=quickLinks(metadata,store,async()=>assert.fail(),async req=>{
    paths.push(new URL(req.url).pathname);
    if(req.url===browser.tokenEndpoint) return Response.json(grant);
    if(req.url===browser.revocationEndpoint) return new Response(null);
    return new Response('private',{status:401});
  });
  const [write,out]=await Promise.all([run(create),run({kind:'logout'})]);
  assert.equal(write.kind,'error');
  assert.equal(out.connected,false);
  assert.equal(store.value,null);
  assert.deepEqual(paths,['/token','/api/v1/links','/revoke','/revoke']);
});

test('rejects hostile inputs, arbitrary operations and bad list responses without rendering provider diagnostics',async ()=>{
  let count=0;
  const run=quickLinks(metadata,storage(session()),async()=>proof,async()=>{
    count++;
    return Response.json({items:[{...item,status:'deleted'}],nextCursor:'next'});
  });
  for(const value of [null,'file:///tmp/foo','chrome://settings','data:text/plain,hello','https://a:b@private.test','https://@site.test/',
    'https:relative','https://a.test/path\nsecret','https://a.test/space here','https://a.test/'+ 'x'.repeat(4096)]) {
    assert.equal(isDestination(value),false);
    assert.equal((await run({...create,destinationUrl:value})).kind,'error');
  }
  for(const action of [{kind:'open',url:'https://example.test'},{kind:'delete',id},
    {...create,slug:'bad slug'},{...create,title:'a'.repeat(513)},{...create,clientId:'unknown'},{kind:'list',q:'a'.repeat(257)}]) {
    assert.equal((await run(action)).kind,'error');
  }
  assert.equal(count,0);
  assert.equal((await run({kind:'list'})).kind,'error');
  assert.equal(count,1);
  const intent=createRequest();
  const first=intent.begin(link.destinationUrl,'');
  assert.equal(intent.begin(link.destinationUrl,'  ').key,first.key);
  const second=intent.begin(link.destinationUrl,'new');
  assert.notEqual(second.key,first.key);
  intent.complete(second);
  assert.equal(intent.begin(link.destinationUrl,'').key,first.key);
  intent.complete(first);
  assert.notEqual(intent.begin(link.destinationUrl,'').key,first.key);
});

test('create verifies the destination, slug, state and initial settings before offering a short URL',async()=>{
  const form=createRequest();
  const action=form.begin('https://SITE.test:443',' Demo ',' 資料 ');
  const receipt={...link,destinationUrl:'https://site.test/',folderId:null,tagIds:[]};
  const accept=(body,tag=etag)=>Response.json(body,{status:201,headers:{ETag:tag}});
  const send=reply=>quickLinks(metadata,storage(session()),async()=>assert.fail(),reply);
  const api=send(async req=>{
    assert.deepEqual(await req.json(),{destinationUrl:'https://SITE.test:443',slug:'Demo',title:'資料'});
    return accept(receipt);
  });
  assert.deepEqual(await api(action),{kind:'created',shortUrl:link.shortUrl});
  for (const tag of [etag.replace('-v1','-v2'),etag.replace('0001-v1','0002-v1')]) {
    assert.equal((await send(()=>accept(receipt,tag))(action)).uncertain,true);
  }
  for (const change of [
    {destinationUrl:'https://other.test/'},{slug:'other',shortUrl:'https://short.test/other'},
    {status:'paused'},{status:'deleted'},{revision:2},{folderId:id},{tagIds:[id]},
  ]) {
    const reply=await send(()=>accept({...receipt,...change}))(action);
    assert.equal(reply.kind,'error');
    assert.equal(reply.uncertain,true);
    assert.doesNotMatch(JSON.stringify(reply),/https:|shortUrl|other/);
  }
  const auto=form.begin('https://site.test/','');
  assert.equal((await send(()=>accept(receipt))(auto)).uncertain,true);
  assert.deepEqual(await send(()=>accept({...receipt,slug:'a123bc',shortUrl:'https://short.test/a123bc'}))(auto),
    {kind:'created',shortUrl:'https://short.test/a123bc'});
});

test('retry matches Core normalization, keeps the exact first body and never restarts the retry clock',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000000});
  const form=createRequest();
  const first=form.begin('https://SITE.test:443','Demo','資料');
  form.reject(first,{kind:'error',error:'missing',uncertain:true});
  assert.equal(form.retry('https://site.test/','demo',' 資料 ').uncertain,true);
  assert.equal(form.retry('https://site.test/','demo','別の名前'),undefined);
  assert.equal(form.reject(first,{kind:'error',error:'rejected'}).uncertain,true);
  assert.deepEqual(form.begin('https://site.test/','demo',' 資料 '),first);
  assert.notEqual(form.begin('https://site.test/','demo','別の名前').key,first.key);
  assert.notEqual(form.begin('https://site.test/?q=1','demo','資料').key,first.key);
  const hour=60*60*1000;
  t.mock.timers.tick(22*hour);
  assert.deepEqual(form.begin('https://site.test/','demo','資料'),first);
  t.mock.timers.tick(hour);
  assert.equal(form.begin('https://site.test/','demo','資料'),null);
  t.mock.timers.setTime(1000001);
  assert.equal(form.retry('https://site.test/','demo','資料').expired,true);
  assert.equal(form.begin('https://site.test/','demo','資料'),null);
  t.mock.timers.setTime(999999);
  assert.equal(form.retry('https://site.test/','demo','別の名前').expired,true);
  t.mock.timers.setTime(1000002);
  assert.equal(form.begin('https://site.test/','Demo','別の名前'),null);
  assert.equal(form.begin('https://site.test/','demo','資料'),null);
  assert.equal(createProblem('https://site.test/','a'.repeat(64),'あ'.repeat(512)),'');
  assert.match(createProblem('https://site.test/','a'.repeat(65),''),/64/);
  assert.match(createProblem('https://site.test/','','あ'.repeat(513)),/512/);
});

test('only a first structured refusal releases the key and retry deadline',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000000});
  const args = [link.destinationUrl,'Demo','案内'];
  const form = createRequest();
  const problem = {status:409,type:'about:blank',title:'Conflict',detail:'private',code:'slug_taken',requestId:'test'};
  const headers = {'Content-Type':'application/problem+json'};
  const send = reply => quickLinks(metadata,storage(session()),async()=>assert.fail(),reply);
  const refused = send(()=>Response.json(problem,{status:409,headers}));
  const first = form.begin(...args);
  assert.equal(form.reject(first,await refused(first)).rejected,true);
  assert.deepEqual(form.options(),[]);
  t.mock.timers.tick(23*3600000);
  const second = form.begin(...args);
  assert.notEqual(second.key,first.key);
  for (const response of [
    ()=>new Response('private',{status:409}),
    ()=>Response.json({...problem,status:422},{status:409,headers}),
    ()=>Response.json({...problem,status:408},{status:408,headers}),
    ()=>Response.json({...problem,status:503},{status:503,headers}),
  ]) {
    const pending = createRequest();
    const intent = pending.begin(...args);
    const failure = pending.reject(intent,await send(response)(intent));
    assert.equal(failure.uncertain,true);
    assert.doesNotMatch(failure.error,/private/);
    assert.equal(pending.reject(intent,await refused(intent)).uncertain,true);
    assert.deepEqual(pending.begin(...args),intent);
  }
  assert.equal(form.reject(second,{kind:'error',error:'unknown'}).uncertain,true);
  form.reject(first,await refused(first));
  assert.deepEqual(form.begin(...args),second);
});

test('resume selects only unresolved forms, keeps exact drafts and never revives a late or expired selection',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000000});
  const form=createRequest();
  const url=link.destinationUrl;
  const a=form.begin(url,'Demo','会場入口');
  const b=form.begin(url,'Visitor','来場者用');
  assert.deepEqual(form.options(),[]);
  for(const intent of [a,b]) form.reject(intent,{kind:'error',error:'unknown',uncertain:true});
  const draft={url:'https://site.test/other?hidden',slug:'bad slug',title:' 書きかけ '};
  const [first,second]=form.options(draft);
  assert.match(first.label,/Demo.*会場入口.*site.test/);
  assert.match(second.label,/Visitor.*来場者用.*site.test/);
  assert.doesNotMatch(JSON.stringify(form.options()),/article|private|hidden|[0-9a-f]{8}-/);
  const restored=form.restore(first.id,draft);
  assert.deepEqual(restored,{url,slug:'Demo',title:'会場入口'});
  assert.deepEqual(form.begin(url,'demo','会場入口'),a);
  const other=form.restore(second.id,restored);
  assert.deepEqual(other,{url,slug:'Visitor',title:'来場者用'});
  const [,saved]=form.options(other);
  assert.match(saved.label,/下書き.*書きかけ/);
  const draft2={...draft,title:'別の下書き'};
  assert.deepEqual(form.restore(saved.id,draft2),draft);
  assert.equal(form.restore(saved.id),undefined);
  assert.deepEqual(form.restore(form.options().at(-1).id),draft2);
  form.complete(a);
  assert.equal(form.restore(first.id,draft),undefined);
  t.mock.timers.tick(23*3600000);
  assert.match(form.options()[0].label,/再試行期限切れ/);
  t.mock.timers.setTime(1000001);
  assert.deepEqual(form.restore(second.id),other);
  assert.equal(form.begin(url,'Visitor','来場者用'),null);
  assert.equal(form.retry(url,'Visitor','来場者用').expired,true);
  assert.equal(form.options().length,1);
});

test('elapsed time closes retries even if the wall clock still shows less than one hour',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000000});
  let elapsed = 120;
  t.mock.method(performance,'now',()=>elapsed);
  const form = createRequest();
  const args = ['https://site.test/book', 'Demo', '資料'];
  const first = form.begin(...args);
  form.reject(first,{kind:'error',error:'unknown',uncertain:true});
  elapsed += 23 * 60 * 60 * 1000 - 1;
  assert.deepEqual(form.begin(...args),first);
  elapsed++;
  assert.equal(form.retry(...args).expired,true);
  assert.equal(form.begin(...args),null);
  elapsed = 121;
  assert.equal(form.begin(...args),null);
});

test('an omitted period differs from explicit null settings on an active row',async()=>{
  for (const [fields,expected] of [[{},'公開期間を確認できません'],[{startsAt:null},'公開期間を確認できません'],
    [{expiresAt:null,startsAt:null},''],[{expiresAt:'2025-01-01T00:00:00.000Z'},'期限切れ']]) {
    const run = quickLinks(metadata,storage(session()),async()=>assert.fail(),()=>
      Response.json({items:[{...item,...fields}],nextCursor:null}));
    const list = await run({kind:'list'});
    assert.equal(list.kind,'list');
    assert.equal(periodLabel(list.items[0],Date.parse('2026-12-29T00:00:00Z')),expected);
  }
});

test('uncertain writes and failed searches give separate advice without diagnostics or stale results',async()=>{
  const send=fn=>quickLinks(metadata,storage(session()),async()=>assert.fail(),fn);
  for(const fail of [()=>{throw Error('private');},()=>new Response('private',{status:503}),()=>Response.json({bad:'private'})]) {
    const run=send(fail);
    const created=await run(create);
    assert.equal(created.uncertain,true);
    const read=await run({kind:'list'});
    assert.match(read.error,/一覧/);
    assert.doesNotMatch(read.error,/作成/);
    assert.doesNotMatch(JSON.stringify([created,read]),/private/);
  }
  for(const items of [[{...item,isFavorite:false}],[{...item,isFavorite:undefined}],[{...item,etag:'"other"'}],[item,item]]) {
    const result=await send(()=>Response.json({items,nextCursor:null}))({kind:'list',favorite:true});
    assert.equal(result.kind,'error');
  }
});

test('a second command signing out during delayed refresh never resurrects the session',async()=>{
  const store=storage({...session(),expiresAt:Date.now()-1});
  const started=Promise.withResolvers();
  const response=Promise.withResolvers();
  const calls=[];
  async function send(req) {
    calls.push(new URL(req.url).pathname);
    if(req.url===metadata.tokenEndpoint) {
      started.resolve();
      return response.promise;
    }
    return new Response(null);
  }
  const first=quickLinks(metadata,store,async()=>proof,send);
  const other=quickLinks(metadata,store,async()=>proof,send);
  const pending=first({kind:'list'});
  await started.promise;
  assert.equal((await other({kind:'logout'})).connected,false);
  response.resolve(Response.json(grant));
  assert.equal((await pending).kind,'error');
  assert.deepEqual(await first({kind:'status'}),{kind:'status',connected:false});
  assert.deepEqual(calls,['/token','/revoke','/revoke']);
});

test('search refuses a cursor cycle across pages and never sends an overlong query',async()=>{
  const query={query:'資料',favorites:true,trail:['second','third']};
  const load=async action=>{
    assert.deepEqual(action,{kind:'list',q:'資料',favorite:true,cursor:'third'});
    return {kind:'list',items:[item],cursor:'second'};
  };
  assert.equal((await readPage(load,query)).kind,'error');
  assert.equal((await readPage(()=>assert.fail(),{...query,query:'長'.repeat(257)})).kind,'error');
});

test('primary lookup sends just the slug, verifies the domain and keeps a bounded, retryable cursor',async()=>{
  const otherId = id.slice(0,-1)+'2';
  const other = {...item,id:otherId,etag:'"sl-'+otherId+'-v1"',shortUrl:'https://other.test/demo'};
  const dates = {startsAt:'2026-01-01T00:00:00.000Z',expiresAt:'2026-12-01T00:00:00.000Z'};
  const calls = [];
  const run = quickLinks(metadata,storage(session()),async()=>assert.fail(),req=>{
    const query = Object.fromEntries(new URL(req.url).searchParams);
    calls.push(query);
    if (query.q === item.shortUrl) return Response.json({items:[],nextCursor:null});
    if (!query.cursor) return Response.json({items:[other],nextCursor:'two'});
    if (calls.length===3) return new Response('private',{status:503});
    return Response.json({items:[other,{...item,...dates}],nextCursor:'unused'});
  });
  const filters = {query:item.shortUrl,favorites:true,trail:[]};
  assert.deepEqual(await readPage(run,filters),{kind:'list',items:[],cursor:null});
  const exact = {...filters,primary:true};
  assert.deepEqual(await readPage(run,exact),{kind:'list',items:[],cursor:'two'});
  const next = {...exact,trail:['two']};
  assert.equal((await readPage(run,next)).kind,'error');
  assert.deepEqual(await readPage(run,next),{kind:'list',cursor:null,items:[{
    id,title:item.title,shortUrl:item.shortUrl,site:'site.test',favorite:true,
    startsAt:Date.parse(dates.startsAt),expiresAt:Date.parse(dates.expiresAt),
  }]});
  const lookup = {q:'demo',limit:'200',status:'active',favorite:'true'};
  assert.deepEqual(calls,[{...lookup,q:item.shortUrl,limit:'10'},lookup,
    {...lookup,cursor:'two'},{...lookup,cursor:'two'}]);
  for (const shortUrl of [item.shortUrl+'?private',item.shortUrl+'#extra',item.shortUrl+'/x',
    'https://a@short.test/demo','https://short.test:443/demo','https://short.test/Key',
    'https://Key.test/demo','https://short.test/%64emo']) {
    assert.equal(primaryTerm(shortUrl),undefined);
    assert.equal((await run({kind:'primary',shortUrl})).kind,'error');
    assert.equal((await readPage(()=>assert.fail(),{...exact,query:shortUrl})).kind,'error');
  }
  const pasted = 'HTTPS://Short.Test/DEMO';
  assert.deepEqual(primaryTerm(pasted),{shortUrl:item.shortUrl,slug:'demo'});
  const actions=[];
  const send=async action=>{actions.push(action);return {kind:'list',items:[],cursor:null};};
  for (const primary of [false,true]) await readPage(send,{...filters,query:pasted,primary});
  assert.deepEqual(actions,[
    {kind:'list',q:pasted,favorite:true,cursor:undefined},
    {kind:'primary',shortUrl:item.shortUrl,favorite:true,cursor:undefined},
  ]);
  for (const shortUrl of [pasted,'https://short.test/DEMO']) {
    assert.equal((await run({kind:'primary',shortUrl})).kind,'error');
  }
  assert.equal(calls.length,4);
  const repeated = await readPage(async()=>({kind:'list',cursor:'two',items:[]}),{...exact,trail:['two','three']});
  assert.equal(repeated.kind,'error');
});

test('search rejects paused, deleted, duplicate and invalid-period rows even on an exact hit',async()=>{
  const otherId = id.slice(0,-1)+'2';
  const at = '2026-12-01T00:00:00.000Z';
  for (const items of [[{...item,status:'paused'}],[{...item,status:'deleted'}],
    [item,{...item,id:otherId,etag:'"sl-'+otherId+'-v1"'}],[{...item,startsAt:at,expiresAt:at}]]) {
    const run = quickLinks(metadata,storage(session()),async()=>assert.fail(),()=>
      Response.json({items,nextCursor:null}));
    for (const request of [{kind:'list'},{kind:'primary',shortUrl:item.shortUrl}])
      assert.equal((await run(request)).kind,'error');
  }
});

test('period begins inclusively and ends exclusively, including an open view and cleanup',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const scheduled = {startsAt:1002,expiresAt:2000};
  const states = [];
  const stop = watchPeriods([scheduled,{startsAt:3000}],()=>states.push(period(scheduled)));
  assert.equal(period(scheduled),'scheduled');
  assert.match(periodLabel(scheduled),/開始前/);
  t.mock.timers.tick(2);
  assert.deepEqual(states,['current']);
  t.mock.timers.tick(997);
  assert.equal(period(scheduled),'current');
  t.mock.timers.tick(1);
  assert.deepEqual(states,['current','expired']);
  assert.equal(periodLabel(scheduled),'期限切れ');
  stop();
  t.mock.timers.tick(1000);
  assert.equal(states.length,2);
});
