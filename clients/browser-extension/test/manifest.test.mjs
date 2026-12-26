import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { selection } from '../lib/selection.ts';

test('default Chrome MV3 build has only gesture-scoped access with no network grants',()=>{
  const manifest=JSON.parse(readFileSync('.output/chrome-mv3/manifest.json','utf8'));
  assert.equal(manifest.manifest_version,3);
  assert.deepEqual(manifest.permissions.sort(),['activeTab','contextMenus']);
  assert.deepEqual(manifest.host_permissions,[]);
  assert.equal(manifest.content_scripts,undefined);
  assert.equal(manifest.externally_connectable,undefined);
  assert.equal(manifest.web_accessible_resources,undefined);
  assert.equal(manifest.action.default_popup,'popup.html');
  assert.equal(manifest.background.service_worker,'background.js');
});

test('selected link is scoped to one active tab and expires or is consumed once',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000000});
  const page='https://page.test/path';
  const link='https://chosen.test/link';
  const draft=selection();
  draft.set(18,' '+link+' ');
  assert.deepEqual(draft.take(18,page),{url:link,source:'link'});
  assert.deepEqual(draft.take(18,page),{url:page,source:'page'});
  draft.set(18,link);
  assert.deepEqual(draft.take(19,page),{url:page,source:'page'});
  draft.set(18,'javascript:alert(1)');
  assert.deepEqual(draft.take(18,page),{url:'',source:'invalid'});
  draft.set(18,link);
  t.mock.timers.tick(61000);
  assert.deepEqual(draft.take(18,'chrome://settings'),{url:'',source:'manual'});
});
