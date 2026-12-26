import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stagingConfigs } from '../dist/staging.js';

test('Staging requires explicit existing D1 identifiers and has no public entry routes',()=>{
  const database='00000000-0000-4000-8000-000000000001';
  const name='synthetic-core';
  const account='a'.repeat(32);
  assert.throws(()=>stagingConfigs('',database,name));
  assert.throws(()=>stagingConfigs(account,'',name));
  assert.throws(()=>stagingConfigs(account,database,''));
  const configs=stagingConfigs(account,database,name);
  assert.deepEqual(Object.keys(configs),['admin','redirect']);
  for (const config of Object.values(configs)) {
    assert.equal(config.account_id,account);
    assert.deepEqual(config.d1_databases,[{binding:'CORE_DB',database_name:name,database_id:database}]);
    assert.equal(config.workers_dev,false);
    assert.equal(config.preview_urls,false);
    assert.equal(config.observability.enabled,false);
    assert.equal(config.logpush,false);
    for(const field of ['route','routes','assets','triggers','services']) assert.equal(field in config,false);
  }
  assert.equal(configs.admin.vars.ADMIN_API_ENABLED,'false');
  assert.equal(configs.admin.vars.WEB_API_ENABLED,'false');
  assert.equal('vars' in configs.redirect,false);
});
