import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { origin, raycastRedirect } from '@shoug-link/quick-links/profile';

test('Raycast has six built commands, no personal token preference, and no default metadata',()=>{
  const manifest=JSON.parse(readFileSync('dist/package.json','utf8'));
  assert.deepEqual(manifest.commands.map(c=>c.name),['create','clipboard','search','favorites','dashboard','logout']);
  assert.equal(manifest.preferences,undefined);
  for(const command of manifest.commands) {
    assert.equal(command.preferences,undefined);
    assert.ok(statSync('dist/'+command.name+'.js').size>0);
  }
  assert.equal(JSON.parse(readFileSync('.generated/profile.json','utf8')),null);
});

test('Raycast host adapter binds native PKCE, resource and secure token API without a desktop session',async t=>{
  const issuer='https://synthetic.cloudflareaccess.com';
  const profile={issuer,redirectUri:raycastRedirect,clientId:'synthetic',resource:origin,
    authorizationEndpoint:issuer+'/authorize', tokenEndpoint:issuer+'/token', revocationEndpoint:issuer+'/revoke'};
  let current, redirectURI='com.raycast:/unregistered', proof='invalid';
  const calls=[];
  const verifier='Z'.repeat(43);
  const codeChallenge=createHash('sha256').update(verifier).digest('base64url');
  const state='synthetic-session-state';
  class PKCEClient {
    constructor(options) { calls.push(['client',options.redirectMethod,options.providerId.length]); }
    async authorizationRequest(options) {
      calls.push(['request',options]);
      return {redirectURI,clientId:profile.clientId,state,codeChallenge:proof,codeVerifier:verifier};
    }
    async authorize({url}) {
      calls.push(['authorize',Object.fromEntries(new URL(url).searchParams)]);
      return {authorizationCode:'synthetic-code'};
    }
    async getTokens() { return current; }
    async setTokens(value) { current={...value,updatedAt:new Date()}; }
    async removeTokens() { current=undefined; }
  }
  const adapter={PKCEClient,RedirectMethod:{AppURI:'appURI'}};
  globalThis.testRaycast=adapter;
  t.after(()=>{ delete globalThis.testRaycast; });
  const dir=mkdtempSync(join(tmpdir(),'raycast-session-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const mocks=registerHooks({
    resolve(specifier,context,nextResolve) {
      if (specifier==='@raycast/api') return {
        url:'data:text/javascript,'+encodeURIComponent('export const OAuth = globalThis.testRaycast; export const environment='+JSON.stringify({supportPath:dir})),
        shortCircuit:true,
      };
      if (specifier==='../.generated/profile.json') return {
        url:'data:text/javascript,'+encodeURIComponent('export default '+JSON.stringify(profile)),shortCircuit:true,
      };
      return nextResolve(specifier,context);
    },
  });
  t.after(()=>mocks.deregister());
  t.mock.method(globalThis,'fetch',async req=>{
    calls.push([new URL(req.url).pathname,Object.fromEntries(await req.formData())]);
    if(req.url===profile.tokenEndpoint) return Response.json({
      access_token:'fake-bearer',refresh_token:'fake-refresh',token_type:'Bearer',expires_in:900,
    });
    return new Response(null);
  });
  const {run}=await import('../src/client.ts');
  assert.deepEqual(calls,[['client','appURI',64]]);
  assert.equal((await run({kind:'login'})).kind,'error');
  proof=codeChallenge;
  assert.equal((await run({kind:'login'})).kind,'error');
  assert.equal(calls.some(row=>row[0]==='authorize'),false);
  redirectURI=raycastRedirect;
  assert.deepEqual(await run({kind:'login'}),{kind:'status',connected:true});
  assert.deepEqual(calls.slice(-3),[
    ['request',{endpoint:profile.authorizationEndpoint,clientId:'synthetic',scope:'',extraParameters:{resource:origin}}],
    ['authorize',{client_id:'synthetic',resource:origin,redirect_uri:raycastRedirect,response_type:'code',
      state,code_challenge:codeChallenge,code_challenge_method:'S256'}],
    ['/token',{client_id:'synthetic',resource:origin,redirect_uri:raycastRedirect,grant_type:'authorization_code',
      code:'synthetic-code',code_verifier:verifier}],
  ]);
  assert.equal(current.accessToken,'fake-bearer');
  assert.equal(current.refreshToken,'fake-refresh');
  assert.ok(current.expiresIn<=900 && current.expiresIn>0);
  writeFileSync(join(dir,'session.lock'),'');
  assert.equal((await run({kind:'logout'})).kind,'error');
  assert.equal(current.accessToken,'fake-bearer');
  unlinkSync(join(dir,'session.lock'));
  assert.equal((await run({kind:'logout'})).connected,false);
  assert.equal(current,undefined);
  assert.deepEqual(calls.slice(-2).map(row=>row[1].token_type_hint),['refresh_token','access_token']);
});
