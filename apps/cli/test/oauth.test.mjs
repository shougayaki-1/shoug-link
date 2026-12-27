import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSession, profile } from '../dist/oauth.js';
import { exclusive } from '../dist/native.js';
import { run } from '../dist/commands.js';
import { setup, config, assertion } from '../../admin-worker/test/fixture.mjs';

const issuer = 'https://synthetic.cloudflareaccess.com';
const origin = 'https://link-dev.shoug.org';
const p = profile({
  issuer, resource:origin+'/api/v1', clientId:'public-test-cli',
  authorizationEndpoint:issuer+'/authorize', tokenEndpoint:issuer+'/token',
  revocationEndpoint:issuer+'/revoke',
});

function memory() {
  let value=null;
  return {
    async getPassword(){return value;},
    async setPassword(text){value=text;},
    async deleteCredential(){value=null;return true;},
  };
}

test('rejects arbitrary origins, secrets, issuer mix-up and untrusted endpoints before use',()=>{
  for (const fields of [
    {resource:'https://link.shoug.org'}, {resource:'https://untrusted.test'},
    {tokenEndpoint:'https://other.cloudflareaccess.com/token'},
    {authorizationEndpoint:issuer+'/authorize?secret=test'},
    {issuer:'https://untrusted.test'}, {clientSecret:'forbidden'},
    {tokenEndpoint:'https://synthetic.cloudflareaccess.com@untrusted.test/token'},
    {revocationEndpoint:issuer+'/token'}, {loopbackPort:443},
  ]) assert.throws(()=>profile({...p,...fields}),{reason:'profile'});
});

test('real loopback PKCE, typed CLI, signed Access, SQLite, opaque 401 rotation and revocation',async t=>{
  const {app,db}=setup(t,{config:{...config,origin}});
  const store=memory();
  const callbackStatus=[];
  const exchanges=[];
  const revocations=[];
  const sent=[];
  let authorization;
  async function open(url) {
    authorization=new URL(url);
    const params=authorization.searchParams;
    const redirect=params.get('redirect_uri');
    const state=params.get('state');
    for(const suffix of [
      '?state=invalid&code=test', '?state='+state+'&state='+state+'&code=test',
      '?iss=https%3A%2F%2Funtrusted.test&state='+state+'&code=test',
      '?state='+state+'&code=synthetic-code',
    ]) {
      const response=await fetch(redirect+suffix,{redirect:'error'});
      callbackStatus.push([response.status,response.headers.get('cache-control'),await response.text()]);
    }
  }
  async function transport(request) {
    const url=new URL(request.url);
    assert.equal(request.redirect,'error');
    assert.equal(request.credentials,'omit');
    if (url.origin===issuer) {
      assert.equal(request.method,'POST');
      assert.equal(request.headers.has('authorization'),false);
      const fields=new URLSearchParams(await request.text());
      assert.equal(fields.get('client_id'),p.clientId);
      if (url.href===p.revocationEndpoint) {
        revocations.push(fields.get('token'));
        return new Response(null,{status:200});
      }
      assert.equal(url.href,p.tokenEndpoint);
      exchanges.push(fields);
      return Response.json({token_type:'Bearer',access_token:'oauth:synthetic-access-'+exchanges.length,
        refresh_token:'synthetic-refresh-'+exchanges.length,expires_in:900,resource:p.resource});
    }
    assert.equal(url.origin,origin);
    const auth=request.headers.get('authorization');
    sent.push([auth,request.headers.get('idempotency-key'),await request.clone().text()]);
    if(auth==='Bearer oauth:synthetic-access-1')return new Response('<html>login</html>',{status:401});
    assert.equal(auth,'Bearer oauth:synthetic-access-2');
    request.headers.set('cf-access-jwt-assertion',assertion);
    return app.request(request);
  }
  const session=createSession(p,store,open,transport);
  const logs=[];
  const command=(...args)=>run(args,{
    out:text=>logs.push(text),err:text=>logs.push(text),login:session.login,logout:session.logout,
    withApi:async task=>task(await session.api()),
  });
  assert.equal(await command('login'),0);
  assert.equal(authorization.origin,issuer);
  const args=authorization.searchParams;
  assert.match(args.get('redirect_uri'),/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
  assert.equal(args.get('response_type'),'code');
  assert.equal(args.get('resource'),p.resource);
  assert.equal(args.get('code_challenge_method'),'S256');
  assert.match(args.get('code_challenge'),/^[a-zA-Z0-9][a-zA-Z0-9_-]{42}$/);
  assert.equal(args.has('code_verifier'),false);
  assert.equal(exchanges[0].get('code'),'synthetic-code');
  assert.equal(exchanges[0].get('grant_type'),'authorization_code');
  assert.equal(exchanges[0].get('resource'),p.resource);
  assert.equal(exchanges[0].get('redirect_uri'),args.get('redirect_uri'));
  const verifier=exchanges[0].get('code_verifier');
  assert.equal(createHash('sha256').update(verifier).digest('base64url'),args.get('code_challenge'));
  assert.equal(await command('create','https://example.test/path','--json'),0);
  assert.deepEqual(callbackStatus.map(([status])=>status),[400,400,400,200]);
  assert.ok(callbackStatus.every(([,cache,text])=>cache==='no-store'&&!text.includes('synthetic-code')));
  assert.equal(exchanges[1].get('grant_type'),'refresh_token');
  assert.equal(exchanges[1].get('refresh_token'),'synthetic-refresh-1');
  assert.equal(exchanges[1].get('resource'),p.resource);
  assert.deepEqual(sent[0].slice(1),sent[1].slice(1));
  assert.equal(db.prepare('SELECT count(*) n FROM links').get().n,1);
  assert.equal(await command('logout'),0);
  assert.deepEqual(revocations,['synthetic-refresh-2','oauth:synthetic-access-2']);
  assert.equal(await store.getPassword(),null);
  assert.equal(await command('list'),1);
  assert.equal(sent.length,2);
  assert.doesNotMatch(logs.join(''),/synthetic-|Bearer|code_verifier/);
  assert.ok(!logs.join('').includes(verifier));
});

test('a valid-state denial, duplicate code, or browser failure never exchanges credentials',async()=>{
  for(const suffix of ['&error=access_denied','&code=a&code=b',null]){
    const store=memory();
    let calls=0;
    const session=createSession(p,store,async url=>{
      if (!suffix) throw Error('browser failed');
      const args=new URL(url).searchParams;
      const response=await fetch(args.get('redirect_uri')+'?state='+args.get('state')+suffix);
      await response.text();
    },async()=>{calls++;throw Error();});
    await assert.rejects(session.login(),{reason:'callback'});
    assert.equal(await store.getPassword(),null);
    assert.equal(calls,0);
  }
});

test('invalid refresh responses cannot replace credentials or leak into a resource request',async()=>{
  for(const response of [
    new Response('login',{status:302}),new Response('not json'),
    Response.json({access_token:'fresh',token_type:'Bearer',expires_in:900,resource:'https://other.test'}),
    Response.json({access_token:'fresh',token_type:'Basic',expires_in:900}),
    ...['=', 'oauth:=', 'oauth:a=b', 'other:synthetic-access', 'oauth:', 'oauth:bad:token','other:token','oauth:x\n','oauth:'+'x'.repeat(8187)].map(access_token =>
      Response.json({access_token,token_type:'Bearer',expires_in:900})),
    Response.json({access_token:'fresh',token_type:'Bearer',expires_in:900,extra:'x'.repeat(33000)}),
  ]) {
    const store=memory();
    const stale=JSON.stringify({access:'stale',expires:1,refresh:'opaque'});
    await store.setPassword(stale);
    const session=createSession(p,store,async()=>{},async request=>{
      assert.equal(request.url,p.tokenEndpoint);
      return response;
    });
    const api=await session.api();
    await assert.rejects(api.listLinks(),e=>e.failure.kind==='authentication');
    assert.equal(await store.getPassword(),stale);
  }
});

test('a missing revocation route clears local sign-in without claiming remote revocation',async()=>{
  const store=memory();
  await store.setPassword(JSON.stringify({access:'opaque',expires:1}));
  const session=createSession({...p,revocationEndpoint:undefined},store,async()=>{});
  await assert.rejects(session.logout(),{reason:'revoke'});
  assert.equal(await store.getPassword(),null);
});

test('exclusive credentials never overlap or leave secrets in the filesystem',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'shoug-link-lock-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await exclusive(directory,async()=>{
    assert.equal((await readFile(join(directory,'session.lock'))).length,0);
    await assert.rejects(exclusive(directory,async()=>assert.fail('overlap')),{reason:'locked'});
  });
  await assert.rejects(exclusive(directory,async()=>{throw Error('cancelled');}),/cancelled/);
  assert.deepEqual(await readdir(directory),[]);
});

test('one command never rotates twice, even if a proactively refreshed credential is refused',async()=>{
  const store=memory();
  await store.setPassword(JSON.stringify({access:'expired',expires:1,refresh:'opaque'}));
  const urls=[];
  const session=createSession(p,store,async()=>{},async request=>{
    urls.push(request.url);
    return request.url===p.tokenEndpoint
      ? Response.json({token_type:'Bearer',access_token:'new',expires_in:900,refresh_token:'rotated'})
      : new Response(null,{status:401});
  });
  const api=await session.api();
  await assert.rejects(api.getLink('invalid'),e=>e.failure.kind==='invalid-input');
  assert.deepEqual(urls,[]);
  await assert.rejects(api.listLinks(),e=>e.failure.kind==='authentication');
  assert.deepEqual(urls,[p.tokenEndpoint,origin+'/api/v1/links']);
  assert.equal(JSON.parse(await store.getPassword()).refresh,'rotated');
});

test('only explicit logout removes an unreadable entry and cannot claim a successful remote revoke',async()=>{
  for(const stale of ['', '{broken', '{"version":0}']){
    const store=memory();
    await store.setPassword(stale);
    const session=createSession(p,store,async()=>assert.fail(),async()=>assert.fail());
    await assert.rejects(session.api(),{reason:'corrupt'});
    await assert.rejects(session.login(),{reason:'session'});
    assert.equal(await store.getPassword(),stale);
    await assert.rejects(session.logout(),{reason:'revoke'});
    assert.equal(await store.getPassword(),null);
  }
  const denied=memory();
  await denied.setPassword('preserve-on-failure');
  const session=createSession(p,{...denied,getPassword:async()=>{throw Error('denied');}},async()=>{});
  await assert.rejects(session.logout(),{reason:'store'});
  assert.equal(await denied.getPassword(),'preserve-on-failure');
});

test('logout attempts both revocations independently and reports partial failure',async()=>{
  for (const failure of ['refresh-http','refresh-network','access-http','both']) {
    const store=memory();
    await store.setPassword(JSON.stringify({access:'oauth:synthetic',refresh:'synthetic-refresh',expires:1}));
    const sent=[];
    const session=createSession(p,store,async()=>{},async request=>{
      const fields=new URLSearchParams(await request.text());
      const hint=fields.get('token_type_hint');
      sent.push([request.url,request.redirect,hint,fields.get('token')]);
      if (failure==='refresh-network' && hint==='refresh_token') throw new Error('offline');
      const rejected=failure==='both' || failure===hint.split('_')[0]+'-http';
      return new Response(null,{status:rejected?503:200});
    });
    await assert.rejects(session.logout(),{reason:'revoke'});
    assert.deepEqual(sent,[
      [p.revocationEndpoint,'error','refresh_token','synthetic-refresh'],
      [p.revocationEndpoint,'error','access_token','oauth:synthetic'],
    ]);
    assert.equal(await store.getPassword(),null);
  }
});
