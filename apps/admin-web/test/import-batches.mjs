import assert from 'node:assert/strict';
import { test } from 'node:test';
import { button, startImport } from './ui.mjs';

const destinations=n=>Array.from({length:n},(_,i)=>'https://example.test/new/'+(i+1));

async function grouped(page,items) {
  const dialog=await startImport(page);
  await dialog.getByLabel(/ファイルを開く/).setInputFiles({
    name:'links.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(items)),
  });
  await dialog.getByLabel('名前（title）も取り込む').check();
  await button(dialog,'登録内容を確認').click();
  await dialog.getByText('全'+items.length+'件です。',{exact:false}).waitFor();
  await button(dialog,'20件ずつ確認').click();
  await dialog.getByText('登録する行を選択').waitFor();
  return dialog;
}

export function importBatchTests({workspace,row}) {
  for (const count of [1,21]) test('grouped and single imports ignore a second tap at the review button ('+count+')',async t=>{
    const {page,state}=await workspace(t,320);
    await page.setViewportSize({width:320,height:568});
    const dialog=await startImport(page);
    const field=dialog.getByLabel('登録するURL');
    await field.fill(destinations(count).join('\n'));
    if(count>20) await button(dialog,'登録内容を確認').click();
    const review=button(dialog,count>20?'20件ずつ確認':'登録内容を確認');
    await review.evaluate(el=>el.closest('.sl-panel').scrollTop=el.closest('.sl-panel').scrollHeight);
    const box=await review.boundingBox();
    const x=Math.floor(box.x+box.width*0.77), y=Math.floor(box.y+box.height/2);
    state.create=()=>({});
    await page.touchscreen.tap(x,y);
    const publish=button(dialog,Math.min(20,count)+'件を公開登録');
    await publish.waitFor();
    await page.touchscreen.tap(x,y);
    // Wait until the controls become live, then an intentional press works.
    await publish.click({trial:true});
    assert.deepEqual(state.calls,[]);
    await publish.click();
    await button(dialog,count>20 ? '次の1件を確認' : '結果を閉じる').waitFor();
    assert.equal(state.calls.length,Math.min(20,count));
  });

  test('grouped import protects unknown receipts and does not preselect known duplicates after checking stops',async t=>{
    const {page,state}=await workspace(t,1280);
    const items=Array.from({length:21},(_,i)=>i===20 ? row(202).destinationUrl : i ? 'bad' : 'https://example.test/new');
    state.create=n=>n===1 ? {status:503} : {};
    const dialog=await grouped(page,items);
    await button(dialog,'登録済みの転送先を確認').click();
    await dialog.getByText(/照合完了/).waitFor();
    await button(dialog,'1件を公開登録').click();
    await dialog.getByText('1行目・要再試行').waitFor();
    const discard=page.waitForEvent('dialog');
    const attempt=button(dialog,'再試行情報を破棄').click();
    const prompt=await discard;
    assert.match(prompt.message(),/結果不明の1件.*\n未送信の0件、未確認の範囲1件.*結果表示/);
    await prompt.dismiss();
    await attempt;
    state.hold=Promise.withResolvers();
    await button(dialog,'一覧で同じ転送先を確認').click();
    await button(dialog,'確認を中止').click();
    state.hold.resolve();
    await button(dialog,'残りを再試行').click();
    await button(dialog,'次の1件を確認').click();
    await button(dialog,'照合なしに戻る').click();
    const selected=dialog.getByRole('checkbox',{name:'21行目を登録'});
    assert.equal(await selected.isChecked(),false);
    await selected.check();
    await button(dialog,'1件を公開登録').click({trial:true});
    assert.equal(state.calls.length,2);
    assert.deepEqual(state.calls[0],state.calls[1]);
  });

  test('grouped import ignores a second Stop press when the response swaps the control for Resume',async t=>{
    const {page,state}=await workspace(t,1280);
    state.hold=Promise.withResolvers();
    state.create=async n=>{
      if(n===1) await state.hold.promise;
      return {};
    };
    const dialog=await grouped(page,destinations(21));
    const sent=page.waitForRequest(request=>request.method()==='POST');
    await button(dialog,'20件を公開登録').click();
    await sent;
    const stop=button(dialog,'この1件の後で中断');
    const box=await stop.boundingBox();
    const repeat=()=>page.mouse.click(box.x+box.width/2,box.y+box.height-4);
    await repeat();
    await dialog.getByText(/現在の行を確認して中断/).waitFor();
    state.hold.resolve();
    const resume=button(dialog,'未送信の19件を登録');
    await resume.waitFor();
    await repeat();
    await resume.click({trial:true});
    assert.equal(state.calls.length,1);
    await resume.click();
    await button(dialog,'次の1件を確認').waitFor();
    assert.equal(state.calls.length,20);
  });

  test('grouped import does not discard earlier results silently when the last range is invalid',async t=>{
    const {page,state}=await workspace(t,1280);
    state.create=()=>({});
    const dialog=await grouped(page,['https://example.test/new',...Array(20).fill('bad')]);
    await button(dialog,'1件を公開登録').click();
    await button(dialog,'次の1件を確認').click();
    const discard=page.waitForEvent('dialog');
    const end=button(dialog,'ここで終了').click();
    const prompt=await discard;
    assert.match(prompt.message(),/選択中の範囲1件.*結果表示/);
    await prompt.dismiss();
    await end;
    await button(dialog,'この範囲を除外').click();
    await button(dialog,'短縮URLをコピー（1件）').waitFor();
    assert.equal(state.calls.length,1);
  });

  test('grouped import only publishes the displayed range, checks all ranges once and keeps receipts across ranges',async t=>{
    const {page,state,scans}=await workspace(t,320);
    await page.setViewportSize({width:320,height:568});
    const items=destinations(24).map((destinationUrl,i)=>({destinationUrl,title:'資料'+(i+1)}));
    items[20].destinationUrl='https://EXAMPLE.test:443/new/1';
    items[21].destinationUrl=row(202).destinationUrl;
    state.create=n=>n===21 ? {n:1} : {n:n>21 ? n-1 : n};
    const dialog=await grouped(page,items);
    assert.equal(await dialog.getByRole('listitem').count(),20);
    assert.equal(await dialog.getByText('資料21',{exact:true}).count(),0);
    await button(dialog,'登録済みの転送先を確認').click();
    await dialog.getByText(/登録済みの0件を除外/).waitFor();
    assert.equal(scans.length,2);
    assert.deepEqual(state.calls,[]);
    await button(dialog,'20件を公開登録').click();
    await button(dialog,'次の4件を確認').waitFor();
    assert.deepEqual(state.calls.map(c=>c.body.destinationUrl),destinations(20));
    await button(dialog,'次の4件を確認').click();
    await dialog.getByText('21行目・入力内で重複').waitFor();
    await dialog.getByText('22行目・登録済みのため除外').waitFor();
    await dialog.getByText(/登録済みの1件を除外/).waitFor();
    assert.equal(scans.length,2);
    assert.equal(state.calls.length,20);
    assert.equal(await dialog.getByRole('listitem').count(),4);
    await button(dialog,'この範囲の選択をすべて解除').click();
    await button(dialog,'この範囲を除外').waitFor();
    await button(dialog,'この範囲の候補をすべて選択').click();
    assert.deepEqual(await dialog.getByRole('checkbox').evaluateAll(boxes=>boxes.map(box=>box.checked)),[true,true]);
    assert.equal(state.calls.length,20);
    const region=dialog.getByRole('region',{name:'公開する転送先'});
    const confirm=button(dialog,'2件を公開登録');
    const area=await region.boundingBox();
    assert.ok(area.y+area.height <= (await confirm.boundingBox()).y);
    await confirm.click();
    await dialog.getByText('23行目・要再試行').waitFor();
    assert.equal(state.calls.length,21);
    assert.equal(await button(dialog,'次の4件を確認').count(),0);
    await button(dialog,'閉じる').click();
    await startImport(page);
    await button(dialog,'残りを再試行').click();
    await dialog.getByText('作成済み 22件・残り 0件・除外 2件').waitFor();
    assert.deepEqual(state.calls[20],state.calls[21]);
    assert.equal(state.calls[21].body.title,'資料23');
    assert.deepEqual(state.calls[22].body,items[23]);
    assert.equal(new Set(state.calls.map(c=>c.key)).size,22);
    await button(dialog,'短縮URLをコピー（22件）').click();
    await dialog.getByText('入力順に短縮URLをコピーしました。').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.importCopies),[
      Array.from({length:22},(_,i)=>'https://s.example.test/abc'+String(i+1).padStart(3,'0')).join('\n'),
    ]);
    await dialog.getByLabel('結果の表示範囲').selectOption('0');
    await dialog.getByText('1行目・作成済み',{exact:true}).waitFor();
    assert.equal(await dialog.getByRole('listitem').count(),20);
    assert.equal(state.calls.length,23);
    await button(dialog,'結果を閉じる').click();
    assert.equal(await dialog.getByLabel('登録するURL').inputValue(),'');
  });

  test('grouped import handles excluded ranges, dismissal and a check that went out of date',async t=>{
    const {page,state,scans}=await workspace(t,1280);
    const items=destinations(41).map((url,i)=>i>0 && i<40 ? 'invalid' : url);
    state.create=()=>({});
    const dialog=await grouped(page,items);
    await button(dialog,'登録済みの転送先を確認').click();
    await dialog.getByText(/照合完了/).waitFor();
    await button(dialog,'1件を公開登録').click();
    await button(dialog,'次の20件を確認').waitFor();
    await button(dialog,'閉じる').click();
    await startImport(page);
    await button(dialog,'次の20件を確認').click();
    await button(dialog,'この範囲を除外').click();
    await button(dialog,'次の1件を確認').click();
    await dialog.getByText(/照合が必要です/).waitFor();
    assert.ok(await button(dialog,'1件を公開登録').isDisabled());
    assert.equal(scans.length,2);
    assert.equal(state.calls.length,1);
    state.latest={...row(1),destinationUrl:items[40]};
    await button(dialog,'登録済みの転送先を再確認').click();
    await dialog.getByText('41行目・登録済みのため除外').waitFor();
    page.once('dialog',modal=>modal.dismiss());
    await button(dialog,'ここで終了').click();
    await button(dialog,'この範囲を除外').click();
    await dialog.getByText('作成済み 1件・残り 0件・除外 40件').waitFor();
    assert.equal(scans.length,4);
    assert.equal(state.calls.length,1);
  });

  test('grouped import never takes an oversized prefix or a stale file and renders only twenty rows out of a thousand',async t=>{
    const {page,state}=await workspace(t,320);
    const dialog=await startImport(page);
    const field=dialog.getByLabel('登録するURL');
    const input=destinations(1000).join('\n');
    await field.fill(input);
    await button(dialog,'登録内容を確認').click();
    await button(dialog,'20件ずつ確認').waitFor();
    await field.fill(input+'\nhttps://extra.test/');
    assert.equal(await button(dialog,'20件ずつ確認').count(),0);
    await button(dialog,'登録内容を確認').click();
    await dialog.getByText(/空行を除き1,000件以内/).waitFor();
    assert.equal(await dialog.getByRole('checkbox').count(),0);
    await button(dialog,'入力に戻る').click();
    await field.fill(input);
    await button(dialog,'登録内容を確認').click();
    await button(dialog,'20件ずつ確認').click();
    await dialog.getByText(/全1000件のうち/).waitFor();
    assert.equal(await dialog.getByRole('listitem').count(),20);
    assert.deepEqual(state.calls,[]);
  });
}
