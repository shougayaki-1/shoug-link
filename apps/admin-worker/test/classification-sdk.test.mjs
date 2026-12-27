import assert from 'node:assert/strict';
import test from 'node:test';
import { AdminApiError, createAdminClient } from '@shoug-link/admin-sdk';
import { assertion, config, primary, setup } from './fixture.mjs';

const failure = kind => error => error instanceof AdminApiError && error.failure.kind === kind;
const problem = code => error =>
  failure('problem')(error) && error.failure.problem.code === code;

test('SDK creates and reads nested folders and tags, replaying a lost response only with the same key', async t => {
  const { app, db } = setup(t, { permissions: ['links:read', 'folders:create', 'tags:create'] });
  let loseFirstResponse = true;
  const api = createAdminClient({
    origin: config.origin,
    accessToken: async () => 'synthetic.token',
    async transport(request) {
      assert.equal(request.headers.get('Authorization'), 'Bearer synthetic.token');
      assert.equal(request.headers.has('cf-access-jwt-assertion'), false);
      assert.equal(request.headers.has('If-Match'), false);
      request.headers.set('cf-access-jwt-assertion', assertion);
      const response = await app.request(request);
      if (loseFirstResponse) {
        loseFirstResponse = false;
        assert.equal(response.status, 201);
        throw new Error('Synthetic connection loss after commit');
      }
      return response;
    },
  });
  const createRoot = () => api.createFolder({ name: ' 資料 ' }, 'root');
  await assert.rejects(createRoot(), failure('transport'));
  const committed = db.prepare('SELECT id FROM folders').get();
  assert.ok(committed);
  const root = await createRoot();
  assert.equal(root.id, committed.id);
  assert.equal(root.name, '資料');
  assert.equal(root.parentId, null);
  const child = await api.createFolder({ name: '資料', parentId: root.id }, 'child');
  assert.equal(child.parentId, root.id);
  const tag = await api.createTag({ name: 'カ\u3099イド', color: '#aabcfe' }, 'root');
  assert.equal(tag.name, 'ガイド');
  assert.equal(tag.color, '#AABCFE');
  assert.deepEqual(await api.createTag({ name: 'ガイド', color: '#AABCFE' }, 'root'), tag);
  assert.deepEqual((await api.listTags()).items, [tag]);
  assert.deepEqual((await api.listFolders()).items, [root, child].sort((a, b) => a.id.localeCompare(b.id)));
  await assert.rejects(api.createFolder({ name: '別名' }, 'root'), problem('idempotency_conflict'));
  await assert.rejects(api.createTag({ name: 'ガイド' }, 'new-key'), problem('classification_name_taken'));
  db.exec("DELETE FROM principal_permissions WHERE permission='folders:create'");
  await assert.rejects(createRoot(), problem('folders_create_denied'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox_events').get().n, 3);
});

test('SDK validates classification inputs before reading credentials and rejects inconsistent receipts', async () => {
  let tokenReads = 0;
  const api = createAdminClient({
    origin: config.origin,
    accessToken: async () => { tokenReads++; return 'synthetic.token'; },
    transport: async request => Response.json(request.url.endsWith('/folders')
      ? { id: primary, name: '資料', parentId: primary, sortOrder: 0 }
      : { id: primary, name: '資料', color: '#123456' }, { status: 201 }),
  });
  await assert.rejects(api.createTag({ name: '資料', color: 'red' }, 'tag'), failure('invalid-input'));
  await assert.rejects(api.createFolder({ name: '資料', parentId: '../folder' }, 'root'), failure('invalid-input'));
  await assert.rejects(api.createFolder({ name: '資料' }, ''), failure('invalid-input'));
  assert.equal(tokenReads, 0);
  await assert.rejects(api.createFolder({ name: '資料', parentId: primary }, 'child'), failure('invalid-response'));
  await assert.rejects(api.createTag({ name: '資料' }, 'tag'), failure('invalid-response'));
});
