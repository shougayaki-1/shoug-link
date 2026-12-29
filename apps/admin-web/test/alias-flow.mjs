import { openTool } from './ui.mjs';
import assert from 'node:assert/strict';
import redirect from '../../redirect-worker/dist/index.js';

export async function exerciseAliases({page,db,binding,width,patch,loseReply}) {
  await page.goto('https://admin.test/');
  const destination='https://aliases.test/synthetic';
  await page.getByRole('textbox',{name:'リンク先URL'}).fill(destination);
  await page.getByRole('button',{name:'短縮する'}).click();
  const short=await page.getByRole('textbox',{name:'短縮URL',exact:true}).inputValue();
  const record=db.prepare('SELECT id,revision FROM links WHERE destination_url=?').get(destination);
  const {id}=record;
  const row=page.getByRole('listitem').filter({hasText:short.slice('https://'.length)});
  const current=()=>db.prepare('SELECT revision FROM links WHERE id=?').get(id).revision;
  const open=()=>openTool(page, row, short+' の別名URLを管理');
  const dialog=page.getByRole('dialog',{name:/別名URL/});
  const click=name=>dialog.getByRole('button',{name,exact:true}).click();
  const fits=async()=>assert.ok(await dialog.evaluate(el=>
    el.scrollWidth<=el.clientWidth && [...el.querySelectorAll('select,input,button')].every(control=>{
      const rect=control.getBoundingClientRect();
      return rect.left>=0 && rect.right<=window.innerWidth;
    })));
  const serve=async (url,code)=>{
    const response=await redirect.fetch(new Request(url),{CORE_DB:binding});
    assert.equal(response.status,code);
    assert.equal(response.headers.get('Location'),code===302?destination:null);
  };
  const domain=dialog.getByRole('combobox',{name:'確認済みドメイン'});
  const slug=dialog.getByRole('textbox',{name:'短縮名'});
  const add=dialog.getByRole('button',{name:'別名を追加する'});
  const alias='https://other-short.test/handout';
  const existing=dialog.getByRole('group',{name:alias,exact:true});
  const select=name=>existing.getByRole('button',{name,exact:true}).click();

  if (width===320) {
    await page.route('**/internal/api/domains?*',route=>route.fulfill({status:404}),{times:1});
  }
  await open();
  if (width===320) {
    await dialog.getByText(/別名の管理機能を利用できません/).waitFor();
    await click('再読み込み');
  }
  await dialog.getByText(/履歴を復元しても、別名の設定は戻りません/).waitFor();
  await domain.selectOption({label:'other-short.test'});
  await slug.fill('bad/name');
  assert.equal(await add.isDisabled(),true);
  assert.equal(current(),record.revision);
  await slug.fill('HANDOUT');
  await dialog.getByText(alias,{exact:true}).waitFor();
  await fits();
  await add.click();
  await existing.getByText('別名の設定は有効').waitFor();
  assert.equal(current(),record.revision+1);
  await serve(short,302);
  await serve(alias,302);
  await fits();
  const qr=existing.getByRole('button',{name:'QRコード',exact:true});
  await qr.click();
  await dialog.getByText(/短縮URLとの一致を確認/).waitFor();
  await dialog.getByText(alias,{exact:true}).filter({visible:true}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'PNGで保存'}).isEnabled(),true);
  await page.keyboard.press('Escape');
  await qr.waitFor();
  assert.ok(await qr.evaluate(element=>element===document.activeElement));
  assert.equal(current(),record.revision+1);
  // Simulate unavailable clipboard access without touching the host clipboard.
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}));
  await select('コピー');
  await existing.getByText('別名URLを選択してコピーしてください。').waitFor();
  assert.equal(await page.evaluate(()=>window.getSelection()?.toString()),alias);

  // Lose a committed response. A second attempt must reuse the first key and ETag.
  await select('停止');
  loseReply();
  await click('停止する');
  await dialog.getByText(/変更結果を確認できません/).waitFor();
  await serve(alias,410);
  const paused=current();
  await click('同じ操作を再試行');
  await existing.getByText('別名は停止中').waitFor();
  assert.ok(await qr.isDisabled());
  assert.equal(current(),paused);
  await serve(short,302);
  await select('再開');
  await click('再開する');
  await existing.getByText('別名の設定は有効').waitFor();
  await serve(alias,302);

  await select('削除');
  await dialog.getByText(/再利用できません/).waitFor();
  await click('キャンセル');
  await serve(alias,302);
  const prior=current();
  const concurrent=await patch(id,{status:'paused'},{'If-Match':'"sl-'+id+'-v'+prior+'"','Idempotency-Key':'alias-race'});
  assert.equal(concurrent.status,200);
  await select('削除');
  await click('削除する');
  await dialog.getByText(/ほかの変更が保存されました/).waitFor();
  await dialog.getByText(/未反映の操作/).waitFor();
  await existing.waitFor();
  assert.equal(await existing.getByRole('button',{name:'削除'}).isDisabled(),true);
  assert.ok(await qr.isDisabled());
  assert.equal(current(),prior+1);
  await fits();
  await click('一覧を再取得');
  await row.getByText('停止中',{exact:true}).waitFor();
  await serve(short,410);
  await serve(alias,410);
  db.prepare("UPDATE domains SET status='disabled' WHERE hostname='other-short.test'").run();
  await open();
  await existing.getByText(/ドメイン利用不可/).waitFor();
  await dialog.getByText('停止中',{exact:true}).waitFor();
  await select('停止');
  await click('停止する');
  await existing.getByText(/別名は停止中/).waitFor();
  assert.equal(await existing.getByRole('button',{name:'再開'}).isDisabled(),true);
  await click('閉じる');
  db.prepare("UPDATE domains SET status='active' WHERE hostname='other-short.test'").run();

  await open();
  await select('削除');
  await click('削除する');
  await dialog.getByText('別名URLを削除しました。').waitFor();
  await dialog.getByText('登録済みの別名（0件）').waitFor();
  const retired=current();
  await domain.selectOption({label:'other-short.test'});
  await slug.fill('handout');
  await add.click();
  await dialog.getByText(/このURLは予約済み/).waitFor();
  assert.equal(current(),retired);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM public_urls WHERE link_id=?').get(id).n,2);
  const main=db.prepare('SELECT normalized_slug,enabled,deleted_at FROM public_urls WHERE link_id=? AND is_primary=1').get(id);
  assert.equal(main.normalized_slug,new URL(short).pathname.slice(1));
  assert.equal(main.enabled,1);
  assert.equal(main.deleted_at,null);
  await fits();
  await click('閉じる');
  await row.waitFor();
  const expired=await patch(id,{status:'active',expiresAt:'2020-01-01T00:00:00.000Z'},
    {'If-Match':'"sl-'+id+'-v'+retired+'"','Idempotency-Key':'alias-expired'});
  assert.equal(expired.status,200);
  await page.reload();
  await open();
  await dialog.getByText('期間終了',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
}
