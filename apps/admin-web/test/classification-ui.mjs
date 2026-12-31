import assert from 'node:assert/strict';
import { test } from 'node:test';
import { button, openLink } from './ui.mjs';

const folder = root => root.getByRole('combobox', { name: 'フォルダ', exact: true });
const panel = page => page.getByRole('region', { name: 'フォルダ・タグを管理' });
const edit = page => page.getByRole('dialog', { name: 'フォルダを編集' });
const first = page => page.getByRole('listitem').first();
const submitted = request => ({
  key: request.headers()['idempotency-key'], etag: request.headers()['if-match'], body: request.postData(),
});

async function manage(page) {
  if (page.viewportSize().width < 1200) await button(page.getByRole('navigation', { name:'メイン' }), 'フォルダ').click();
  await button(page, 'フォルダ・タグを管理').click();
  await panel(page).getByLabel('分類名').waitFor();
  return panel(page);
}

async function editFolder(page, id) {
  await panel(page).getByLabel('編集・削除する分類').selectOption('folders/' + id);
  await button(panel(page), '分類の設定を開く').click();
  await edit(page).getByLabel('フォルダ名').waitFor();
  return edit(page);
}

// Control only the two clocks of this synthetic page, never the host clock.
async function clock(page) {
  await page.evaluate(() => {
    const wall = Date.now();
    const elapsed = performance.now();
    window.offsets = [0, 0];
    Date.now = () => wall + window.offsets[0];
    Object.defineProperty(performance, 'now', {value:() => elapsed + window.offsets[1]});
  });
  return (wall, elapsed) => page.evaluate(value => { window.offsets = value; }, [wall, elapsed]);
}

async function catalog(page, fixture) {
  const source = { id: fixture(41).id, name: '計画中', parentId: null, sortOrder: 0 };
  const folders = [source];
  const tags = [];
  const base = new URL(page.url()).origin + '/internal/api/';
  for (const [resource, items] of Object.entries({folders, tags})) {
    await page.route(base + resource + '?*', route => route.fulfill({ json: { items, nextCursor: null } }));
    await page.route(base + resource, route => {
      const fields = route.request().postDataJSON();
      const item = resource === 'folders' ? { ...fields, id:fixture(42).id, sortOrder:0 }
        : { ...fields, id:fixture(51).id, color:null };
      items.push(item);
      return route.fulfill({ status:201, json:item });
    });
  }
  const path = base + 'folders/' + source.id;
  await page.route(path, route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json:source, headers:{etag:'"folder-v1"'} });
    if (request.method() === 'DELETE') folders.shift();
    else Object.assign(source, request.postDataJSON());
    return route.fulfill({ json:{id:source.id} });
  });
  return {source, folders, tags, base, path};
}

export function classificationTests(workspace, fixture) {
  const limit = 23 * 3600_000;
  for (const resource of ['folders', 'tags']) {
    test('classification retry window and deliberate release for POST ' + resource, async t => {
      const isFolder = resource === 'folders';
      const {page} = await workspace(t, isFolder ? 390 : 1440, 844);
      const {base, source} = await catalog(page, fixture);
      const requests = [];
      await page.route(base + resource, route => {
        requests.push(submitted(route.request()));
        if (requests.length === 2) return route.fulfill({status:503});
        if (requests.length > 3) return route.fallback();
        return route.fulfill({status:isFolder ? 409 : 422, json:{code:isFolder ? 'classification_name_taken' : 'invalid_classification'}});
      });
      const manager = await manage(page);
      const setClock = await clock(page);
      const input = manager.getByLabel('分類名');
      if (isFolder) await manager.getByLabel('新しいフォルダの作成先').selectOption(source.id);
      const submit = button(manager, isFolder ? '選択フォルダ内に作成' : 'タグを作成');
      await input.fill('修正前');
      await submit.click();
      await manager.getByText(isFolder ? /同じ名前の分類/ : /名前と親フォルダ/).waitFor();
      await input.fill('調査');
      await submit.click();
      await manager.getByText(/結果を確認できません/).waitFor();
      const retry = button(manager,'同じ操作を再試行');
      const finish = button(manager,'再試行を終了して分類を再取得');
      await setClock(limit - 1, limit - 1);
      await retry.click();
      await manager.getByText(/最初の作成結果は未確認/).waitFor();
      assert.equal(requests.length, 3);
      assert.notEqual(requests[0].key, requests[1].key);
      assert.ok(requests[1].key);
      assert.deepEqual(requests[2], requests[1]);
      assert.deepEqual(JSON.parse(requests[1].body), isFolder ? {name:'調査',parentId:source.id} : {name:'調査'});
      assert.ok(await input.isDisabled());
      await setClock(isFolder ? limit : limit - 1, isFolder ? limit - 1 : limit);
      await retry.click();
      await manager.getByText(/再試行できる時間を過ぎました/).waitFor();
      await setClock(0, 0);
      await button(manager,'閉じる').click();
      await manage(page);
      assert.equal(await retry.count(), 0);
      assert.equal(requests.length, 3);
      assert.equal(await input.inputValue(), '調査');
      page.once('dialog', prompt => prompt.dismiss());
      await finish.click();
      assert.ok(await input.isDisabled());
      let reads = 0;
      await page.route(base + resource + '?*', route => { reads++; return route.fallback(); });
      page.once('dialog', prompt => prompt.accept());
      await finish.click();
      await manager.getByText(/再試行を終了しました/).waitFor();
      assert.equal(await input.inputValue(), '');
      assert.equal(reads, 1);
      assert.equal(requests.length, 3);
      await input.fill('別の分類');
      await button(manager, isFolder ? '最上位にフォルダを作成' : 'タグを作成').click();
      await manager.getByText('別の分類を作成しました。').waitFor();
      assert.equal(requests.length, 4);
      assert.notEqual(requests[3].key, requests[1].key);
    });
  }

  test('classification retry can be ended even when the catalog fails to load', async t => {
    const {page} = await workspace(t, 320, 640);
    const {base} = await catalog(page, fixture);
    let writes = 0;
    await page.route(base + 'tags', route => { writes++; return route.fulfill({status:503}); });
    const manager = await manage(page);
    await manager.getByLabel('分類名').fill('未確認のタグ');
    await button(manager, 'タグを作成').tap();
    await button(manager, '同じ操作を再試行').waitFor();
    await button(manager, '閉じる').tap();
    await page.route(base + 'tags?*', route => route.fulfill({status:503}), {times:1});
    await button(page, '絞り込み').tap();
    const filters = page.getByRole('dialog', {name:'絞り込み'});
    await filters.getByText(/分類を取得できませんでした/).waitFor();
    await filters.getByText(/未確認のタグ/).waitFor();
    page.once('dialog', prompt => prompt.accept());
    await button(filters, '再試行を終了して分類を再取得').tap();
    await filters.getByText(/再試行を終了しました/).waitFor();
    await folder(filters).waitFor();
    await filters.getByText('分類を作成', {exact:true}).tap();
    assert.equal(await filters.getByLabel('分類名').inputValue(), '');
    assert.equal(writes, 1);
  });

  for (const method of ['PATCH','DELETE']) {
    test('classification retry window retains a rejected ' + method + ' and stays closed after clock rollback', async t => {
      const remove = method === 'DELETE';
      const {page} = await workspace(t, remove ? 320 : 1440, 800);
      const {path, source} = await catalog(page, fixture);
      const requests = [];
      await page.route(path, route => {
        if (route.request().method() !== method) return route.fallback();
        requests.push(submitted(route.request()));
        if (requests.length === 1) return route.fulfill({status:503});
        return route.fulfill({status:remove ? 404 : 409, json:{code:remove ? 'not_found' : 'classification_name_taken'}});
      });
      const manager = await manage(page);
      const editor = await editFolder(page, source.id);
      const setClock = await clock(page);
      if (remove) await button(editor, '削除を確認').click();
      else await editor.getByLabel('フォルダ名').fill('変更後');
      const modal = remove ? page.getByRole('dialog', {name:'フォルダを削除'}) : editor;
      await button(modal, remove ? '削除する' : '変更を保存').click();
      const retry = button(modal, '同じ操作を再試行');
      await setClock(limit - 1, limit - 1);
      await retry.click();
      await modal.getByText(/最初の変更結果は未確認/).waitFor();
      assert.equal(requests.length, 2);
      assert.ok(requests[0].key);
      assert.equal(requests[0].etag, '"folder-v1"');
      assert.equal(requests[0].body, remove ? null : JSON.stringify({name:'変更後'}));
      assert.deepEqual(requests[1], requests[0]);
      await setClock(remove ? -1 : limit, 0);
      await retry.click();
      await modal.getByText(/再試行できる時間を過ぎました/).waitFor();
      await setClock(0, 0);
      page.once('dialog', prompt => prompt.dismiss());
      await button(modal, '閉じる').click();
      assert.equal(await retry.count(), 0);
      assert.equal(requests.length, 2);
      page.once('dialog', prompt => prompt.accept());
      await button(modal, '閉じる').click();
      await manager.getByLabel('分類名').waitFor();
      assert.equal(requests.length, 2);
    });
  }

  for (const width of [390, 1440]) {
    test('classification editing survives Back while typing, saving and retrying at ' + width, async t => {
      const { page } = await workspace(t, width, 900);
      const {source, path} = await catalog(page, fixture);
      const requests = [];
      const sent = Promise.withResolvers();
      const release = Promise.withResolvers();
      await page.route(path, async route => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        requests.push(submitted(route.request()));
        if (requests.length > 1) return route.fallback();
        sent.resolve();
        await release.promise;
        return route.fulfill({status:503});
      });
      const prompts = [];
      page.on('dialog', async prompt => { prompts.push(prompt.message()); await prompt.dismiss(); });
      await button(page.getByRole('navigation', {name:'メイン'}), 'お気に入り').click();
      await page.getByRole('combobox', {name:'並び順'}).selectOption('oldest');
      const manager = await manage(page);
      const modal = await editFolder(page, source.id);
      const name = modal.getByLabel('フォルダ名');
      await name.fill('新しい予定');
      const canUnload = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', {cancelable:true})));
      assert.equal(await canUnload(), false);
      await page.goBack();
      assert.equal(new URL(page.url()).search, width < 1200 ? '?favorite=true&sort=oldest' : '?favorite=true');
      assert.equal(await name.inputValue(), '新しい予定');
      await page.keyboard.press('Escape');
      assert.match(prompts[0], /未保存/);
      await button(modal, '変更を保存').click();
      await sent.promise;
      try {
        await page.goBack();
        assert.equal(new URL(page.url()).search, width < 1200 ? '?favorite=true' : '');
        assert.ok(await button(modal, '閉じる').isDisabled());
        await page.keyboard.press('Escape');
        assert.ok(await name.isVisible());
      } finally { release.resolve(); }
      await modal.getByText(/結果が未確認/).waitFor();
      await page.goForward();
      assert.ok(await name.isDisabled());
      assert.equal(await name.inputValue(), '新しい予定');
      await button(modal, '閉じる').click();
      assert.match(prompts[1], /未確認/);
      await button(modal, '同じ操作を再試行').click();
      await manager.getByText('フォルダを更新しました。').waitFor();
      assert.equal(await canUnload(), true);
      assert.equal(requests.length, 2);
      assert.ok(requests[0].key);
      assert.equal(requests[0].etag, '"folder-v1"');
      assert.deepEqual(JSON.parse(requests[0].body), {name:'新しい予定'});
      assert.deepEqual(requests[1], requests[0]);
      assert.doesNotMatch(await page.evaluate(() => JSON.stringify([location.href, history.state, localStorage, sessionStorage])), /新しい予定|folder-v1/);
      assert.equal(await page.getByRole('searchbox', {includeHidden:true}).inputValue(), '');
    });

    test('classification filters apply pending search once and keep choices over Back at ' + width, async t => {
      const {page, items, reads} = await workspace(t, width, 844);
      const {source} = await catalog(page, fixture);
      for (const item of items) item.folderId = source.id;
      const filters = page.getByRole('dialog', {name:'絞り込み'});
      await page.getByRole('searchbox').fill('資料');
      await button(page, '絞り込み').click();
      await folder(filters).selectOption(source.id);
      await page.waitForTimeout(320);
      assert.deepEqual(reads, [{}]);
      await button(filters, '適用').click();
      await page.getByText(/1ページ目・5件/).waitFor();
      const applied = {q:'資料', folderId:source.id};
      assert.deepEqual(reads, [{}, applied]);
      await page.getByRole('combobox', {name:'並び順'}).selectOption('oldest');
      await page.getByText(/1ページ目・5件（古い順）/).waitFor();
      await button(page, '絞り込み（1条件）').click();
      const favorite = filters.getByRole('checkbox', {name:'お気に入りのみ'});
      await favorite.check();
      await page.goBack();
      assert.ok(await favorite.isChecked());
      assert.equal(await folder(filters).inputValue(), source.id);
      await button(filters, '適用').click();
      await page.getByText(/1ページ目・1件（新しい順）/).waitFor();
      assert.deepEqual(reads.at(-1), {...applied, favorite:'true'});
      await button(page, '条件を解除').click();
      await page.locator('.sl-results[aria-busy=false]').waitFor();
      assert.deepEqual(reads.at(-1), {});
    });
  }

  test('classification creation keeps its original parent across sheets and a failed response', async t => {
    const {page} = await workspace(t, 390, 844);
    const {source,base} = await catalog(page, fixture);
    const requests = [];
    const sent = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route(base+'folders', async route => {
      requests.push(submitted(route.request()));
      if (requests.length > 1) return route.fallback();
      sent.resolve();
      await release.promise;
      return route.fulfill({status:503});
    });
    const manager = await manage(page);
    await manager.getByLabel('新しいフォルダの作成先').selectOption(source.id);
    await manager.getByLabel('編集・削除する分類').selectOption('folders/' + source.id);
    await manager.getByLabel('分類名').fill('調査');
    await button(manager,'選択フォルダ内に作成').tap();
    await sent.promise;
    const filters = page.getByRole('dialog', {name:'絞り込み'});
    try {
      assert.ok(await button(manager, '分類の設定を開く').isDisabled());
      assert.equal(await button(manager, '再試行を終了して分類を再取得').count(), 0);
      await button(manager,'閉じる').tap();
      await button(page,'絞り込み').tap();
      await filters.getByText(/送信時のフォルダ作成先.*計画中/).waitFor();
      assert.equal(await folder(filters).inputValue(), '');
    } finally { release.resolve(); }
    await button(filters,'同じ操作を再試行').tap();
    await filters.getByText('調査を作成しました。').waitFor();
    assert.equal(requests.length, 2);
    assert.ok(requests[0].key);
    assert.deepEqual(JSON.parse(requests[0].body), {name:'調査',parentId:source.id});
    assert.deepEqual(requests[1],requests[0]);
    assert.equal(await folder(filters).inputValue(), '');
  });

  test('a pending search waits for dialogs outside classification controls as well', async t => {
    const {page,reads} = await workspace(t, 1440, 900);
    const detail = await openLink(page, first(page));
    const title = detail.getByLabel('名前', {exact:true});
    await title.fill('編集は残す');
    await page.getByRole('searchbox').fill('資料');
    await button(page,'作成オプション').click();
    const options = page.getByRole('dialog', {name:'作成オプション'});
    await options.getByLabel('名前', {exact:true}).fill('作成の下書き');
    await page.waitForTimeout(320);
    assert.equal(await page.getByText('変更を破棄しますか？').count(), 0);
    await button(options,'閉じる').click();
    await button(page, '編集を続ける').click();
    assert.equal(await title.inputValue(), '編集は残す');
    assert.deepEqual(reads, [{}]);
  });

  test('classification filter never applies a missing choice after deletion from the same sheet', async t => {
    const {page, reads} = await workspace(t, 320, 640);
    const {source} = await catalog(page, fixture);
    await button(page,'絞り込み').tap();
    const filters = page.getByRole('dialog', {name:'絞り込み'});
    await folder(filters).selectOption(source.id);
    await filters.getByText('分類を管理',{exact:true}).tap();
    await filters.getByLabel('編集・削除する分類').selectOption('folders/' + source.id);
    await button(filters, '分類の設定を開く').click();
    await button(edit(page), '削除を確認').click();
    await button(page.getByRole('dialog', {name:'フォルダを削除'}), '削除する').click();
    await filters.getByText(/指定した分類が見つかりません/).waitFor();
    assert.ok(await button(filters,'適用').isDisabled());
    assert.match(await folder(filters).locator('option:checked').textContent(), /見つかりません/);
    await button(filters, '分類を解除').tap();
    await button(filters, '適用').tap();
    await page.locator('.sl-results[aria-busy=false]').waitFor();
    assert.deepEqual(reads, [{}, {}]);
  });

  test('failed classification refresh blocks the patch until verification succeeds', async t => {
    const {page, writes} = await workspace(t, 1440, 900);
    const {source, base} = await catalog(page, fixture);
    const detail = await openLink(page, first(page));
    await folder(detail).selectOption(source.id);
    const manager = await manage(page);
    const modal = await editFolder(page,source.id);
    await modal.getByLabel('フォルダ名').fill('再取得後の名前');
    let failed = true;
    await page.route(base + 'tags?*', route => failed ? route.fulfill({status:503}) : route.fallback());
    await button(modal,'変更を保存').click();
    await manager.getByText(/分類を取得できませんでした/).waitFor();
    await button(manager,'閉じる').click();
    await detail.getByText(/分類を取得できませんでした/).waitFor();
    await detail.getByLabel('名前',{exact:true}).press('Control+Enter');
    assert.ok(await button(detail,'保存').isDisabled());
    assert.deepEqual(writes, []);
    failed = false;
    await button(detail,'再試行').click();
    assert.equal(await folder(detail).locator('option:checked').textContent(), '再取得後の名前');
    await button(detail,'保存').click();
    await page.getByText('変更を保存しました。').waitFor();
    assert.deepEqual(writes.map(write => write.body), [{folderId:source.id}]);
  });

  test('classification changes update a live edit and never route a reused name to the old folder', async t => {
    const { page, writes } = await workspace(t, 1440, 960);
    const { source, folders, tags } = await catalog(page, fixture);
    const detail = await openLink(page, first(page));
    const title = detail.getByLabel('名前', { exact:true });
    await title.fill('編集中の資料');
    await folder(detail).selectOption(source.id);
    await detail.getByText('説明・タグ・公開期間').click();
    const manager = await manage(page);
    const modal = await editFolder(page, source.id);
    await modal.getByLabel('フォルダ名').fill('完了済み');
    await button(modal, '変更を保存').click();
    await manager.getByText('フォルダを更新しました。').waitFor();
    await manager.getByLabel('分類名').fill('計画中');
    await button(manager, '最上位にフォルダを作成').click();
    await manager.getByText('計画中を作成しました。').waitFor();
    await manager.getByLabel('分類名').fill('明日');
    await button(manager, 'タグを作成').click();
    await manager.getByText('明日を作成しました。').waitFor();
    await button(manager, '閉じる').click();
    await detail.getByRole('checkbox', { name:'明日' }).check();
    assert.equal(await title.inputValue(), '編集中の資料');
    assert.equal(await folder(detail).inputValue(), source.id);
    assert.equal(await folder(detail).locator('option:checked').textContent(), '完了済み');
    await folder(detail).selectOption({label:'計画中'});
    await button(detail, '保存').click();
    await page.getByText('変更を保存しました。').waitFor();
    assert.deepEqual(writes.map(write => write.body), [
      { title:'編集中の資料', folderId:folders[1].id, tagIds:[tags[0].id] },
    ]);
  });

  test('a deleted classification blocks a new patch, without taking an unrelated title with it', async t => {
    const { page, writes } = await workspace(t, 1440, 900);
    const {source} = await catalog(page, fixture);
    const detail = await openLink(page, first(page));
    const title = detail.getByLabel('名前', {exact:true});
    await title.fill('別の変更');
    await folder(detail).selectOption(source.id);
    const manager = await manage(page);
    await button(await editFolder(page, source.id), '削除を確認').click();
    await button(page.getByRole('dialog', {name:'フォルダを削除'}), '削除する').click();
    await manager.getByText('フォルダを削除しました。').waitFor();
    await button(manager, '閉じる').click();
    await detail.getByText(/現在の分類を確認できません/).waitFor();
    assert.ok(await button(detail,'保存').isDisabled());
    await title.press('Control+Enter');
    await button(detail,'分類の変更を取り消す').click();
    assert.equal(await title.inputValue(), '別の変更');
    await title.press('Control+Enter');
    await page.getByText('変更を保存しました。').waitFor();
    assert.deepEqual(writes.map(write => write.body), [{title:'別の変更'}]);
  });

  test('an unconfirmed link edit can replay the original classification even after its removal', async t => {
    const {page, items} = await workspace(t, 1440, 900);
    const {source, base} = await catalog(page, fixture);
    const sent = [];
    await page.route(base + 'links/' + items[0].id, route => {
      sent.push(submitted(route.request()));
      return route.fulfill({status:503});
    });
    const detail = await openLink(page, first(page));
    await folder(detail).selectOption(source.id);
    await button(detail, '保存').click();
    const retry = button(detail, '同じ内容で再試行');
    await retry.waitFor();
    const manager = await manage(page);
    await button(await editFolder(page, source.id), '削除を確認').click();
    await button(page.getByRole('dialog', {name:'フォルダを削除'}), '削除する').click();
    await manager.getByText('フォルダを削除しました。').waitFor();
    await button(manager, '閉じる').click();
    await detail.getByText(/現在の分類を確認できません/).waitFor();
    assert.equal(await button(detail,'分類の変更を取り消す').count(), 0);
    await retry.click();
    await retry.waitFor();
    assert.equal(sent.length, 2);
    assert.ok(sent[0].key);
    assert.equal(sent[0].etag, items[0].etag);
    assert.deepEqual(JSON.parse(sent[0].body), {folderId:source.id});
    assert.deepEqual(sent[1], sent[0]);
  });

  test('classification changes require review for a new creation but keep the same unconfirmed POST', async t => {
    const { page } = await workspace(t, 390, 844);
    const { source, base } = await catalog(page, fixture);
    const sent = [];
    await page.route(base + 'links', route => {
      if (route.request().method() !== 'POST') return route.fallback();
      sent.push(submitted(route.request()));
      return route.fulfill({status:503});
    });
    const create = page.getByRole('region', { name:'リンクを短縮' });
    const options = page.getByRole('dialog', { name:'作成オプション' });
    const url = create.getByLabel('リンク先URL');
    await url.fill('https://example.test/first');
    await button(create,'作成オプション').tap();
    await options.getByText('フォルダ・タグ', {exact:true}).tap();
    await folder(options).selectOption(source.id);
    await button(options,'下書きに戻る').tap();
    await button(create,'短縮する').tap();
    await create.getByText(/結果を確認できませんでした/).waitFor();
    await url.fill('https://example.test/another');
    const manager = await manage(page);
    const modal = await editFolder(page, source.id);
    await modal.getByLabel('フォルダ名').fill('見直し中');
    await button(modal,'変更を保存').click();
    await manager.getByText('フォルダを更新しました。').waitFor();
    await button(manager,'閉じる').tap();
    await create.getByText(/ドメインまたは分類が変わりました/).waitFor();
    assert.ok(await button(create,'短縮する').isDisabled());
    await button(create,'作成オプション').tap();
    assert.equal(await folder(options).locator('option:checked').textContent(), '見直し中');
    await button(options,'下書きに戻る').tap();
    await create.getByText('見直し中').waitFor();
    assert.ok(await button(create,'短縮する').isEnabled());
    await url.fill('https://example.test/first');
    await button(create,'同じ操作を再試行').tap();
    await create.getByText(/結果を確認できませんでした/).waitFor();
    assert.equal(sent.length, 2);
    assert.ok(sent[0].key);
    assert.deepEqual(sent[1], sent[0]);
    assert.deepEqual(JSON.parse(sent[0].body), {destinationUrl:'https://example.test/first', folderId:source.id});
  });
}
