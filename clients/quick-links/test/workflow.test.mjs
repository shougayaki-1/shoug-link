import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { authorizationUrl, browserCode, createRequest, isDestination, notConfigured, quickLinks } from '../dist/index.js';
import { profile, origin, raycastRedirect } from '../dist/profile.js';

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
const item = {...link, title:'Sample', description:'sensitive',etag:'"1"',isFavorite:true};
const proof = {code:'sample.code',verifier:'A'.repeat(43)};
const challenge = verifier => createHash('sha256').update(verifier).digest('base64url');
const grant = { access_token:'oauth:sample-access', refresh_token:'sample-refresh', token_type:'bearer', expires_in:900 };
const session = () => ({ accessToken:'old', refreshToken:'rotate', expiresAt:Date.now()+900000 });
const storage = value => ({
  value, async load(){ return this.value; }, async save(next){ this.value=next; }, async clear(){ this.value=null; },
});
const create = createRequest().begin(link.destinationUrl,link.slug);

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
      return Response.json(link,{status:201,headers:{ETag:'"1"'}});
    }
    calls.push(['read',auth]);
    assert.deepEqual(Object.fromEntries(url.searchParams),{status:'active',favorite:'true',q:'例',limit:'10'});
    return Response.json({items:[item],nextCursor:'next'});
  });
  const [created,list]=await Promise.all([run(create),run({kind:'list',favorite:true,q:'例'})]);
  assert.deepEqual(created,{kind:'created',shortUrl:link.shortUrl});
  assert.deepEqual(list,{kind:'list',items:[{title:'Sample',site:'site.test',id,shortUrl:link.shortUrl}],cursor:'next'});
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
  for(const value of [null,'file:///tmp/foo','chrome://settings','data:text/plain,hello','https://a:b@private.test',
    'https:relative','https://a.test/path\nsecret','https://a.test/space here','https://a.test/'+ 'x'.repeat(4096)]) {
    assert.equal(isDestination(value),false);
    assert.equal((await run({...create,destinationUrl:value})).kind,'error');
  }
  for(const action of [{kind:'open',url:'https://example.test'},{kind:'delete',id},
    {...create,slug:'bad slug'},{...create,clientId:'unknown'},{kind:'list',q:'a'.repeat(257)}]) {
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
