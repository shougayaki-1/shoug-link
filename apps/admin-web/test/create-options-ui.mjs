import assert from 'node:assert/strict';
import { test } from 'node:test';
import { button } from './ui.mjs';

function controls(page) {
  const create = page.getByRole('region', { name: 'リンクを短縮' });
  const options = page.getByRole('dialog', { name: '作成オプション' });
  return { create, options, open: () => button(create, '作成オプション').click(),
    apply: () => button(options, '下書きに戻る').click(), submit: () => button(create, '短縮する').click(),
    retry: () => button(create, '同じ操作を再試行').click() };
}

export function createOptionTests(workspace, fixture) {
  test('resume distinguishes otherwise identical submissions by their original tag names', async t => {
    const {page}=await workspace(t,320,640);
    const {create,options,open,apply,submit,retry}=controls(page);
    const tags=[{id:fixture(72).id,name:'公開用',color:null},{id:fixture(73).id,name:'資料'.repeat(64),color:null}];
    const attempts=[];
    const destinationUrl='https://example.test/doc';
    await page.route('**/internal/api/tags?*', route=>route.fulfill({json:{items:tags,nextCursor:null}}));
    await page.route('**/internal/api/links',route=>{
      const req=route.request();
      if (req.method() !== 'POST') return route.fallback();
      attempts.push({key:req.headers()['idempotency-key'],body:req.postDataJSON()});
      return route.fulfill({status:503});
    });
    await create.getByLabel('リンク先URL').fill(destinationUrl);
    for (const [index,tag] of tags.entries()) {
      await open();
      if (!index) await options.getByText('フォルダ・タグ',{exact:true}).click();
      else await options.getByRole('checkbox',{name:tags[0].name}).uncheck();
      await options.getByRole('checkbox',{name:tag.name}).check();
      await apply();
      await submit();
      await create.getByText(/結果を確認できません/).waitFor();
    }
    await create.getByLabel('リンク先URL').fill('https://draft.test/');
    await button(create,'未確認の入力（2件）').click();
    const panel=page.getByRole('dialog',{name:'作成を再開'});
    const names=panel.getByRole('textbox',{name:'送信時のタグ（1件）'});
    assert.equal(await names.inputValue(),tags[1].name);
    assert.ok(await names.evaluate(el=>el.readOnly));
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await panel.getByRole('combobox',{name:'入力を選択'}).selectOption('1');
    assert.equal(await names.inputValue(),tags[0].name);
    await button(panel,'入力に戻す').click();
    assert.equal(attempts.length,2);
    await retry();
    await create.getByText(/結果を確認できません/).waitFor();
    assert.deepEqual(attempts.map(call=>call.body),[0,1,0].map(i=>({destinationUrl,tagIds:[tags[i].id]})));
    assert.ok(attempts[0].key && attempts[1].key && attempts[0].key !== attempts[1].key);
    assert.equal(attempts[2].key,attempts[0].key);
  });

  test('create options reject an oversized Japanese note locally and let the user shorten it', async t => {
    const { page } = await workspace(t, 320, 640, 'dark');
    const { create, options, open, apply, submit } = controls(page);
    const destinationUrl = 'https://example.test/'.padEnd(4096, 'a');
    const sent = [];
    await page.route('**/internal/api/links', route => {
      if (route.request().method() !== 'POST') return route.fallback();
      sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 422, json: { code: 'invalid_link' } });
    });
    await create.getByLabel('リンク先URL').fill(destinationUrl);
    await open();
    const description = options.getByRole('textbox', { name: '説明' });
    await description.fill('あ'.repeat(4096));
    await apply();
    await submit();
    await create.getByText(/合計が送信上限を超えています/).waitFor();
    assert.deepEqual(sent, []);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('shoug-link-review-create')), null);
    assert.ok(await button(create, '短縮する').isEnabled());
    assert.ok(await create.evaluate(el => el.scrollWidth <= el.clientWidth));
    await open();
    assert.equal((await description.inputValue()).length, 4096);
    await description.fill('短い説明');
    await apply();
    await submit();
    await create.getByText(/リンク先URLを受け付けられません/).waitFor();
    assert.deepEqual(sent, [{ destinationUrl, description: '短い説明' }]);
  });

  test('create options block a stale first choice and verify a reselected host without replacing the retry key', async t => {
    const { page } = await workspace(t, 320, 640);
    const { create, options, open, apply, submit, retry } = controls(page);
    const domainId = fixture(88).id;
    const { id, status, revision, destinationUrl, etag, createdAt } = fixture(70);
    const slug = 'abc789';
    const attempts = [];
    let hostname = 'initial.test';
    await page.route('**/internal/api/domains?*', route => route.fulfill({ json: {
      items: [{ id: domainId, hostname, isDefault: true }], nextCursor: null,
    } }));
    await page.route('**/internal/api/links', route => {
      const req = route.request();
      if (req.method() !== 'POST') return route.fallback();
      attempts.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() });
      if (attempts.length === 1) return route.fulfill({ status: 503 });
      return route.fulfill({ status: 201, headers: { etag }, json: {
        id, status, revision, destinationUrl, createdAt, slug, shortUrl: 'https://' + hostname + '/' + slug,
      } });
    });
    await page.route('**/internal/api/links/' + id + '/versions/1', route => route.fulfill({ json: {
      version: 1, changeType: 'create', createdAt, restoredFromVersion: null,
      snapshot: { slug, status, destinationUrl, title: '', description: null, domainId },
    } }));
    const choose = async () => {
      await options.getByRole('combobox', { name: '使用するドメイン' }).selectOption(domainId);
      await apply();
      await create.getByText(hostname, { exact: true }).waitFor();
    };
    await create.getByLabel('リンク先URL').fill(destinationUrl);
    await open();
    await options.getByText('短縮ドメイン', { exact: true }).tap();
    await choose();
    for (const [name, action] of [['original.test', '短縮する'], ['updated.test', '同じ操作を再試行']]) {
      hostname = name;
      await open();
      await options.getByText(/利用を確認できません/).waitFor();
      await button(options, '閉じる').tap();
      await create.getByText(/ドメインまたは分類が変わりました/).waitFor();
      assert.ok(await button(create, action).isDisabled());
      await create.getByLabel('リンク先URL').press('Enter');
      assert.equal(attempts.length, name === 'original.test' ? 0 : 1);
      if (name === 'updated.test') {
        await create.getByLabel('リンク先URL').fill('https://draft.test/other');
        await button(create, '未確認の入力（1件）').click();
        await button(page.getByRole('dialog', {name:'作成を再開'}), '入力に戻す').click();
        assert.equal(await create.getByLabel('リンク先URL').inputValue(), destinationUrl);
        assert.ok(await button(create, action).isDisabled());
        await create.getByLabel('リンク先URL').press('Enter');
        assert.equal(attempts.length, 1);
      }
      await open();
      await choose();
      if (name === 'original.test') {
        await submit();
        await create.getByText(/作成の結果を確認できません/).waitFor();
      } else await retry();
    }
    await button(create, 'URLをコピー').tap();
    assert.deepEqual(await page.evaluate(() => window.copies), ['https://updated.test/' + slug]);
    assert.ok(attempts[0].key);
    assert.deepEqual(attempts, Array(2).fill({ key: attempts[0].key, body: { destinationUrl, domainId } }));
  });

  test('create options pin a verified hostname across pages, reject changed domains, and retry without a new key', async t => {
    const { page } = await workspace(t, 390);
    const { create, options, open, apply, submit, retry } = controls(page);
    const main = { id: fixture(90).id, hostname: 'short.test', isDefault: true };
    const other = { id: fixture(91).id, hostname: 'second.test', isDefault: false };
    const domains = [];
    const attempts = [];
    const versions = [];
    let missing = false;
    await page.route('**/internal/api/domains?*', route => {
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      domains.push(params);
      if (domains.length === 1) return route.fulfill({ json: {
        items: [main, { ...other, hostname: main.hostname }], nextCursor: null,
      } });
      if (missing) return route.fulfill({ json: { items: [main], nextCursor: null } });
      return route.fulfill({ json: params.cursor ? { items: [other], nextCursor: null }
        : { items: [main], nextCursor: 'domains.' + main.id } });
    });
    const { id, status, revision, destinationUrl, etag, createdAt } = fixture(72);
    const slug = 'my-report';
    const short = 'https://' + other.hostname + '/' + slug;
    await page.route('**/internal/api/links', route => {
      const req = route.request();
      if (req.method() !== 'POST') return route.fallback();
      attempts.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() });
      const shortUrl = attempts.length === 1 ? 'https://' + main.hostname + '/' + slug : short;
      return route.fulfill({ status: 201, headers: { etag }, json: {
        id, status, revision, destinationUrl, createdAt, slug, shortUrl,
      } });
    });
    await page.route('**/internal/api/links/' + id + '/versions/1', route => {
      versions.push(route.request().url());
      return route.fulfill({ json: { version: 1, changeType: 'create', createdAt, restoredFromVersion: null,
        snapshot: { slug, status, destinationUrl, title: '', description: null, domainId: versions.length === 1 ? main.id : other.id } } });
    });
    await create.getByLabel('リンク先URL').fill(destinationUrl);
    await open();
    await options.getByLabel('短縮名', { exact: true }).fill('MY-REPORT');
    assert.deepEqual(domains, []);
    await options.getByText('短縮ドメイン', { exact: true }).tap();
    await options.getByText(/短縮ドメインを取得できません/).waitFor();
    assert.ok(await button(options, '下書きに戻る').isEnabled());
    await button(options, '再取得').tap();
    await options.getByRole('combobox', { name: '使用するドメイン' }).selectOption(other.id);
    await options.getByText(short, { exact: true }).waitFor();
    assert.deepEqual(domains.at(-1), { limit: '200', cursor: 'domains.' + main.id });
    await apply();
    await create.getByText('second.test/my-report', { exact: true }).waitFor();
    await submit();
    const unknown = create.getByText(/作成時の設定を確認できません/);
    await unknown.waitFor();
    assert.deepEqual(versions, []);
    assert.equal(await button(create, 'URLをコピー').count(), 0);
    await page.locator('.sl-results[aria-busy=false]').waitFor();
    missing = true;
    await open();
    await options.getByText(/利用を確認できません/).waitFor();
    assert.ok(await button(options, '下書きに戻る').isDisabled());
    await button(options, '既定に戻す').tap();
    assert.ok(await button(options, '下書きに戻る').isEnabled());
    await button(options, '閉じる').tap();
    await retry();
    await unknown.waitFor();
    assert.equal(versions.length, 1);
    await retry();
    await button(create, 'URLをコピー').tap();
    assert.deepEqual(await page.evaluate(() => window.copies), [short]);
    assert.equal(versions.length, 2);
    assert.equal(attempts.length, 3);
    assert.ok(attempts[0].key);
    assert.deepEqual(attempts, Array(3).fill(attempts[0]));
    assert.deepEqual(attempts[0].body, { destinationUrl, slug, domainId: other.id });
  });

  test('create options load classifications on demand, retain a missing selection and retry the exact tag set', async t => {
    const { page } = await workspace(t, 320, 640);
    const { create, options, open, apply, submit, retry } = controls(page);
    const folderId = fixture(81).id;
    const tags = [82, 83].map(n => ({ id: fixture(n).id, name: 'タグ' + n, color: null }));
    const tagIds = tags.map(t => t.id);
    const picked = { id: folderId, name: '資料', parentId: null, sortOrder: 0 };
    const loads = [];
    const attempts = [];
    let missing = false;
    await page.route('**/internal/api/folders?*', route => {
      loads.push('folders');
      return route.fulfill({ json: { items: [picked], nextCursor: null } });
    });
    await page.route('**/internal/api/tags?*', route => {
      loads.push('tags');
      if (loads.filter(name => name === 'tags').length === 1) return route.fulfill({ status: 503 });
      return route.fulfill({ json: { items: missing ? tags.slice(1) : tags, nextCursor: null } });
    });
    const { id, etag, status, revision, destinationUrl, createdAt } = fixture(71);
    await page.route('**/internal/api/links', route => {
      const req = route.request();
      if (req.method() !== 'POST') return route.fallback();
      attempts.push({ body: req.postDataJSON(), key: req.headers()['idempotency-key'] });
      return route.fulfill({ status: 201, headers: { etag }, json: {
        id, status, revision, destinationUrl, createdAt, slug: 'tag123', shortUrl: 'https://s.example.test/tag123',
        folderId, tagIds: attempts.length === 1 ? tagIds.slice(1) : tagIds,
      } });
    });
    await create.getByLabel('リンク先URL').fill(destinationUrl);
    await open();
    const section = options.getByText('フォルダ・タグ', { exact: true });
    await section.waitFor();
    assert.deepEqual(loads, []);
    await section.tap();
    await options.getByText(/分類を取得できません/).waitFor();
    assert.ok(await button(options, '下書きに戻る').isEnabled());
    await button(options, '再試行').tap();
    await options.getByRole('combobox', { name: 'フォルダ' }).selectOption(folderId);
    for (const tag of tags.toReversed()) await options.getByRole('checkbox', { name: tag.name }).check();
    assert.ok(await options.evaluate(el => el.scrollWidth <= el.clientWidth));
    await apply();
    await create.getByText(/資料 ・ タグ2件/).waitFor();
    await submit();
    await create.getByText(/作成時の設定を確認できません/).waitFor();
    await page.locator('.sl-results[aria-busy=false]').waitFor();
    missing = true;
    await open();
    await options.getByText(/現在の分類を確認できません/).waitFor();
    assert.ok(await button(options, '下書きに戻る').isDisabled());
    await button(options, '分類を解除').tap();
    assert.ok(await button(options, '下書きに戻る').isEnabled());
    await button(options, '閉じる').tap();
    await retry();
    await button(create, 'URLをコピー').waitFor();
    assert.equal(attempts.length, 2);
    assert.ok(attempts[0].key);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.deepEqual(attempts[0].body, { destinationUrl, folderId, tagIds });
  });

  test('create options require list access for notes and reuse the original intent after a mismatched history read', async t => {
    const { page, items } = await workspace(t, 390);
    const { create, options, open, apply, submit, retry } = controls(page);
    const description = options.getByRole('textbox', { name: '説明' });
    const list = page.getByRole('region', { name: 'リンク一覧' });
    await page.route('**/internal/api/links?*', route => route.fulfill({ status: 403 }), { times: 1 });
    await page.getByRole('searchbox').fill('資料');
    await page.getByRole('searchbox').press('Enter');
    await list.getByText(/リンクを閲覧する権限/).waitFor();
    await open();
    assert.ok(await description.isDisabled());
    assert.equal(await options.getByText('短縮ドメイン', { exact: true }).count(), 0);
    assert.equal(await options.getByText('フォルダ・タグ', { exact: true }).count(), 0);
    assert.ok(await options.getByLabel('名前', { exact: true }).isEnabled());
    await button(options, '閉じる').click();
    await button(list, '再試行').click();
    await list.getByRole('listitem').first().waitFor();

    const note = '1行目\n2行目のメモ';
    const item = { ...fixture(70), slug: 'memo12', shortUrl: 'https://s.example.test/memo12', description: note };
    const { id, slug, status, revision, shortUrl, destinationUrl, createdAt, title, etag } = item;
    const attempts = [];
    const reads = [];
    await page.route('**/internal/api/links', route => {
      const req = route.request();
      if (req.method() !== 'POST') return route.fallback();
      attempts.push({ body: req.postDataJSON(), key: req.headers()['idempotency-key'] });
      if (attempts.length === 1) items.unshift(item);
      return route.fulfill({ status: 201, headers: { etag },
        json: { id, slug, status, revision, shortUrl, destinationUrl, createdAt } });
    });
    await page.route('**/internal/api/links/' + id + '/versions/1', route => {
      reads.push(route.request().url());
      return route.fulfill({ json: { version: 1, changeType: 'create', restoredFromVersion: null, createdAt,
        snapshot: { slug, status, destinationUrl, title, domainId: fixture(80).id, description: reads.length === 1 ? null : note } } });
    });
    await create.getByLabel('リンク先URL').fill(destinationUrl);
    await open();
    await description.fill('あ'.repeat(4097));
    assert.ok(await button(options, '下書きに戻る').isDisabled());
    await description.fill(note);
    await options.getByLabel('名前', { exact: true }).fill(title);
    await apply();
    await create.getByText(/説明あり/).waitFor();
    assert.deepEqual(reads, []);
    await submit();
    await create.getByText(/作成時の設定を確認できません/).waitFor();
    await list.getByText(title, { exact: true }).waitFor();
    assert.equal(await button(create, 'URLをコピー').count(), 0);
    await open();
    assert.equal(await description.inputValue(), note);
    await description.fill('変更');
    await apply();
    assert.ok(await button(create, '短縮する').isEnabled());
    await open();
    await description.fill(note);
    await apply();
    await retry();
    await button(create, 'URLをコピー').waitFor();
    assert.equal(attempts.length, 2);
    assert.equal(reads.length, 2);
    assert.ok(attempts[0].key);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.deepEqual(attempts[0].body, { destinationUrl, title, description: note });
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    await open();
    assert.equal(await description.inputValue(), '');
  });
}
