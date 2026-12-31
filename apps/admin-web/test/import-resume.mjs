import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { button, openLink, startImport , startExport } from './ui.mjs';

const first = 'https://example.test/first';
const second = 'https://example.test/next?event=1#agenda';
const third = 'https://example.test/next?event=2#agenda';

async function close(dialog) {
  await button(dialog,'閉じる').click();
  await dialog.waitFor({ state:'hidden' });
}

export function importResumeTests({ workspace, review, row }) {
  function issued(n, destinationUrl) {
    const id = '019c187b-0000-7000-8000-' + String(n).padStart(12,'0');
    const slug = 'abc' + String(n).padStart(3,'0');
    return { ...row(1), id, etag:'"sl-' + id + '-v1"', status:'active', destinationUrl,
      slug, shortUrl:'https://s.example.test/' + slug, title:'' };
  }

  for (const width of [320,1280]) test('a lost first receipt refreshes only the visible page and never confirms by URL at ' + width, async t => {
    const { page, state, scans } = await workspace(t,width);
    state.create = n => {
      if (n === 1) state.latest = issued(1,first);
      return { status:n === 1 ? 503 : 201, n:1 };
    };
    const dialog = await review(page,first);
    await button(dialog,'1件を公開登録').click();
    await dialog.getByText('1行目・要再試行').waitFor();
    await close(dialog);
    await page.getByRole('listitem').first().getByText(/abc001/).first().waitFor();
    assert.deepEqual(state.pages,[{},{}]);
    assert.equal(scans.length,0);
    await startExport(page);
    const panel = page.getByRole('dialog',{name:'エクスポート'});
    const event = page.waitForEvent('download');
    await button(panel,'JSONを保存').click();
    const data = JSON.parse(await readFile(await (await event).path(),'utf8'));
    assert.equal(data.items[0].shortUrl,state.latest.shortUrl);
    await close(panel);
    await startImport(page);
    await button(dialog,'一覧で同じ転送先を確認').click();
    await dialog.getByText(/同じ転送先が1件あります/).waitFor();
    assert.equal(state.calls.length,1);
    assert.equal(await button(dialog,'短縮URLをコピー（1件）').count(),0);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await button(dialog,'残りを再試行').click();
    await dialog.getByText('1行目・作成済み').waitFor();
    assert.deepEqual(state.calls[1],state.calls[0]);
  });

  for (const status of [201,503]) test('a single creation (' + status + ') invalidates only checked unsent rows after a stop', async t => {
    const { page, state, scans } = await workspace(t,320);
    const release = Promise.withResolvers(), sent = Promise.withResolvers();
    state.create = async n => {
      if (n === 1) { sent.resolve(); await release.promise; }
      if (n === 2) { state.latest = issued(2,second); return { status }; }
      return {};
    };
    const dialog = await review(page,[first,row(2).destinationUrl,second,'https://skip.test/',third].join('\n'));
    await dialog.getByRole('checkbox',{name:'4行目を登録'}).uncheck();
    await button(dialog,'登録済みの転送先を確認').click();
    await dialog.getByText('2行目・登録済みのため除外').waitFor();
    try {
      await button(dialog,'3件を公開登録').click();
      await sent.promise;
      await button(dialog,'この1件の後で中断').click();
    } finally { release.resolve(); }
    await dialog.getByText(/未送信の行から再開/).waitFor();
    await close(dialog);
    const form = page.getByRole('region',{name:'リンクを短縮'});
    await form.getByLabel('リンク先URL').fill(second);
    await button(form,'短縮する').click();
    await button(form,status === 201 ? 'URLをコピー' : '同じ操作を再試行').waitFor();
    await startImport(page);
    const register = button(dialog,'未送信の2件を登録');
    assert.ok(await register.isDisabled());
    assert.equal(scans.length,2);
    const check = button(dialog,'再確認して未送信の重複を除外');
    state.failure = 503;
    await check.click();
    await dialog.getByText(/照合は完了していません/).waitFor();
    assert.ok(await register.isDisabled());
    state.failure = 0;
    await check.click();
    await dialog.getByText('3行目・登録済みのため除外').waitFor();
    await button(dialog,'未送信の1件を登録').click();
    await dialog.getByText(/処理が完了しました/).waitFor();
    assert.deepEqual(state.calls.map(call=>call.body.destinationUrl),[first,second,third]);
    assert.equal(await dialog.getByText('2行目・登録済みのため除外').count(),1);
    assert.equal(await dialog.getByText('4行目・選択外').count(),1);
    await button(dialog,'短縮URLをコピー（2件）').click();
    assert.deepEqual(await page.evaluate(()=>window.importCopies),['https://s.example.test/abc001\nhttps://s.example.test/abc003']);
  });

  test('an ambiguous row keeps its key and title while a changed destination blocks later writes', async t => {
    const { page, state } = await workspace(t,1280);
    state.create = n => ({ status:n === 1 ? 503 : 201, n:1 });
    const dialog = await review(page, JSON.stringify([{ destinationUrl:first, title:'説明会' },second]),'json',true);
    await button(dialog,'登録済みの転送先を確認').click();
    await dialog.getByText(/照合完了/).waitFor();
    await button(dialog,'2件を公開登録').click();
    await dialog.getByText('1行目・要再試行').waitFor();
    await close(dialog);

    const item = row(1);
    await page.route('**/internal/api/links/' + item.id, async route => {
      const { etag, ...json } = state.latest = {
        ...item, ...route.request().postDataJSON(), revision:2, etag:'"sl-' + item.id + '-v2"',
      };
      await route.fulfill({ json, headers:{etag} });
    });
    const editor = await openLink(page,page.getByRole('listitem').first());
    await editor.getByLabel('リンク先URL').fill(second);
    await button(editor,'保存').click();
    await editor.waitFor({ state:'detached' });
    await startImport(page);
    await button(dialog,'結果不明の1件だけ再試行').click();
    await dialog.getByText('1行目・作成済み').waitFor();
    assert.deepEqual(state.calls[0].body,{destinationUrl:first,title:'説明会'});
    assert.deepEqual(state.calls[1],state.calls[0]);
    assert.ok(await button(dialog,'未送信の1件を登録').isDisabled());
    await button(dialog,'再確認して未送信の重複を除外').click();
    await dialog.getByText('2行目・登録済みのため除外').waitFor();
    assert.equal(state.calls.length,2);
  });

  test('a pending search waits for the import panel before prompting about unsaved details',async t=>{
    const {page,state}=await workspace(t,1280);
    const detail=await openLink(page,page.getByRole('listitem').first());
    const title=detail.getByLabel('名前',{exact:true});
    await title.fill('編集中の名前');
    const search=page.getByRole('searchbox');
    await search.fill('未確定の検索');
    const dialog=await startImport(page);
    const input=dialog.getByLabel('登録するURL');
    await input.fill('https://example.test/draft');
    await page.waitForTimeout(350); // Longer than the 240 ms search delay.
    assert.equal(await page.getByText('変更を破棄しますか？').count(),0);
    assert.equal(await page.getByRole('dialog').count(),1);
    assert.equal(await input.evaluate(el=>document.activeElement===el),true);
    await button(dialog,'閉じる').click();
    await button(page,'編集を続ける').click();
    assert.equal(await title.inputValue(),'編集中の名前');
    assert.equal(await search.inputValue(),'');
    await startImport(page);
    assert.equal(await input.inputValue(),'https://example.test/draft');
    assert.deepEqual(state.pages,[{}]);
    assert.deepEqual(state.calls,[]);
  });

  test('checking an unknown import never resets the filter, cursor or a different edit draft', async t => {
    const filters = { status:'paused', sort:'oldest', q:'資料' };
    const { page, state, scans } = await workspace(t,1280,'?'+new URLSearchParams(filters));
    state.create = () => ({ status:503 });
    await button(page,'次へ').click();
    await page.getByText('資料 51',{exact:true}).waitFor();
    const editor = await openLink(page,page.getByRole('listitem').first());
    const title = editor.getByLabel('名前',{exact:true});
    await title.fill('保存前');
    const dialog = await review(page,second);
    await button(dialog,'1件を公開登録').click();
    await dialog.getByText('1行目・要再試行').waitFor();
    state.hold = Promise.withResolvers();
    await button(dialog,'一覧で同じ転送先を確認').click();
    await dialog.getByText(/転送先を確認中… 200件/).waitFor();
    assert.ok(await button(dialog,'残りを再試行').isDisabled());
    await close(dialog);
    state.hold.resolve();
    assert.equal(await title.inputValue(),'保存前');
    assert.deepEqual(state.pages,[filters,{...filters,cursor:'50'},{...filters,cursor:'50'}]);
    assert.deepEqual(scans,[{limit:'200'},{limit:'200',cursor:'200'}]);
    await startImport(page);
    assert.equal(await dialog.getByText(/成否を確定できません/).count(),0);
    assert.equal(state.calls.length,1);
  });

  test('a completed edit stops an already checked queue after the outstanding receipt', async t => {
    const { page, state } = await workspace(t,1280);
    const item = row(1);
    const editing = Promise.withResolvers(), edited = Promise.withResolvers();
    const creating = Promise.withResolvers(), created = Promise.withResolvers();
    await page.route('**/internal/api/links/' + item.id, async route => {
      editing.resolve();
      await edited.promise;
      const { etag, ...json } = state.latest = {
        ...item, ...route.request().postDataJSON(), revision:2, etag:'"sl-' + item.id + '-v2"',
      };
      await route.fulfill({ json, headers:{etag} });
    });
    state.create = async () => { creating.resolve(); await created.promise; return {}; };
    const editor = await openLink(page,page.getByRole('listitem').first());
    await editor.getByLabel('リンク先URL').fill(second);
    try {
      await button(editor,'保存').click();
      await editing.promise;
      const dialog = await review(page,[first,second].join('\n'));
      await button(dialog,'登録済みの転送先を確認').click();
      await dialog.getByText(/照合完了/).waitFor();
      await button(dialog,'2件を公開登録').click();
      await creating.promise;
      edited.resolve();
      await dialog.getByText(/現在の行を確認して中断/).waitFor();
      created.resolve();
      await dialog.getByText('1行目・作成済み').waitFor();
      assert.ok(await button(dialog,'未送信の1件を登録').isDisabled());
      await button(dialog,'再確認して未送信の重複を除外').click();
      await dialog.getByText('2行目・登録済みのため除外').waitFor();
      assert.equal(state.calls.length,1);
    } finally { edited.resolve(); created.resolve(); }
  });

  test('an interrupted manual check cannot silently include an unsent duplicate on replay', async t => {
    const { page, state } = await workspace(t,320);
    state.create = n => {
      if (n === 1) state.latest = issued(1,first);
      return { status:n === 1 ? 503 : 201, n:1 };
    };
    const dialog = await review(page,first + '\n' + row(2).destinationUrl);
    await button(dialog,'2件を公開登録').click();
    await dialog.getByText('1行目・要再試行').waitFor();
    state.hold = Promise.withResolvers();
    const check = button(dialog,'再確認して未送信の重複を除外');
    await check.click();
    await dialog.getByText(/転送先を確認中… 200件/).waitFor();
    await button(dialog,'確認を中止').click();
    state.hold.resolve();
    await close(dialog);
    await startImport(page);
    assert.equal(await button(dialog,'残りを再試行').count(),0);
    await button(dialog,'結果不明の1件だけ再試行').waitFor();
    await check.click();
    await dialog.getByText('2行目・登録済みのため除外').waitFor();
    await dialog.getByText('1行目・要再試行').waitFor();
    await button(dialog,'残りを再試行').click();
    await dialog.getByText('1行目・作成済み').waitFor();
    assert.deepEqual(state.calls,[state.calls[0],state.calls[0]]);
  });
}
