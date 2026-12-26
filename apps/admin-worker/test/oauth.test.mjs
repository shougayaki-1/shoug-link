import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdminClient} from '@shoug-link/admin-sdk';
import {isAccessToken,isBearerAuthorization} from '@shoug-link/admin-contract/oauth';
import {config,setup,signed,assertion} from './fixture.mjs';

test('Managed OAuth tokens reach the external API as opaque Bearer values and still need a valid assertion',async t=>{
  const {app}=setup(t);
  let proof=assertion;
  const token='oauth:Synthetic_Az-01.~+/==';
  let requests=0;
  const api=createAdminClient({
    origin:config.origin,accessToken:async()=>token,
    async transport(request) {
      requests++;
      assert.equal(request.headers.get('authorization'),'Bearer '+token);
      request.headers.set('cf-access-jwt-assertion',proof);
      return app.fetch(request);
    },
  });
  assert.equal((await api.listLinks()).items.length,0);
  proof=await signed({audience:'b'.repeat(64)});
  await assert.rejects(api.listLinks());
  assert.equal(requests,2);
});

test('only the exact optional prefix is permitted; malformed or overlong credentials are never sent',async()=>{
  const allowed='oauth:'+'t'.repeat(8186);
  assert.ok(isAccessToken(allowed));
  assert.ok(isBearerAuthorization('bEaReR '+allowed));
  for(const token of [null,{},'',allowed+'t','oauth:','other:token','OAUTH:token','oauth:a:b','oauth:a b','oauth:a\nb']) {
    assert.equal(isAccessToken(token),false);
    const api=createAdminClient({
      origin:config.origin,accessToken:async()=>token,transport:async()=>assert.fail('must not send'),
    });
    await assert.rejects(api.listLinks(),error=>error.failure?.kind==='authentication');
  }
  for(const value of [null,'Bearer  oauth:token','Basic oauth:token','Bearer oauth:token, Bearer token']) {
    assert.equal(isBearerAuthorization(value),false);
  }
});
