import assert from 'node:assert/strict';

// Repeat the same sequence in the MV3 popup and in the synthetic Raycast host.
export async function verifyResume(page,worker) {
  const button=name=>page.getByRole('button',{name,exact:true});
  const url=page.locator('#url'), title=page.locator('#title'), slug=page.locator('#slug');
  const menu=page.getByRole('region',{name:'入力を戻す'});
  const a=menu.getByRole('button',{name:/未確認.*Demo.*会場入口/});
  const b=menu.getByRole('button',{name:/未確認.*Visitor.*来場者用/});
  const draft=menu.getByRole('button',{name:/下書き.*書きかけ/});
  const retry=button('同じ内容で再試行');
  const create=button('短縮URLを作成');
  const at=1800100000000;
  const same='https://chosen.test/selected';
  const longName='会場入口'+'X'.repeat(506)+'東口';
  const before=worker ? await worker.evaluate(()=>globalThis.writeKeys.length) : 0;
  const writes=()=> (worker ?? page).evaluate(skip=>{
    const requests=globalThis.calls?.filter(c=>c.kind==='create');
    const keys=requests ? requests.map(c=>c.key) : globalThis.writeKeys.slice(skip);
    const bodies=requests ?? globalThis.trace.filter(c=>c[0]==='POST').slice(skip).map(c=>c[1]);
    return bodies.map(({destinationUrl,slug,title},i)=>[keys.indexOf(keys[i]),destinationUrl,slug,title]);
  },before);
  await page.evaluate(at=>{Date.now=()=>at;},at);
  await url.fill(same);
  await slug.fill('Demo');
  await title.fill(longName);
  await create.click();
  await retry.waitFor();
  await slug.fill('Visitor');
  await title.fill('来場者用');
  if (!worker) await create.evaluate(node=>{window.oldSubmit=node.invoke;});
  await create.click();
  await retry.waitFor();
  await title.fill(' 書きかけ ');
  await url.fill('https://draft.test/edit?private=hidden');
  await slug.fill('bad slug');
  await b.click();
  assert.equal(await title.inputValue(),'来場者用');
  assert.match(await a.innerText(),/会場入口.{1,20}….{1,12}東口/);
  assert.doesNotMatch(await menu.innerText(),/selected|private|hidden|edit/);
  if (worker) {
    for (const width of [380,320]) {
      await page.setViewportSize({width,height:550});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    }
  }
  await a.click();
  await draft.click();
  assert.deepEqual([await url.inputValue(),await slug.inputValue(),await title.inputValue()],
    ['https://draft.test/edit?private=hidden','bad slug',' 書きかけ ']);
  await a.click();
  assert.deepEqual([await url.inputValue(),await slug.inputValue(),await title.inputValue()],[same,'Demo',longName]);
  if (worker) await worker.evaluate(()=>{
    globalThis.holdWrite={started:Promise.withResolvers(),finished:Promise.withResolvers()};
  });
  else {
    await b.evaluate(node=>{window.oldChoice=node.invoke;});
    await page.evaluate(()=>window.oldSubmit());
  }
  const pair=[[0,same,'Demo',longName],[1,same,'Visitor','来場者用']];
  assert.deepEqual(await writes(),pair);
  await retry.click();
  if (worker) {
    assert.ok(await b.isDisabled());
    assert.ok(await url.isDisabled());
    await worker.evaluate(async()=>{
      await globalThis.holdWrite.started.promise;
      globalThis.holdWrite.finished.resolve();
      globalThis.refusal=true;
    });
  } else {
    await page.waitForFunction(()=>!!window.release);
    await page.evaluate(()=>{window.oldChoice();window.release();});
  }
  await button('別のURLを短縮').waitFor();
  if (!worker) await page.evaluate(()=>window.oldChoice());
  assert.ok(await button('別のURLを短縮').isVisible());
  assert.equal(await a.count(),0);
  assert.equal(await draft.count(),1);
  assert.deepEqual(await writes(),[...pair,pair[0]]);
  await b.click();
  assert.equal(await slug.inputValue(),'Visitor');
  assert.equal(await title.inputValue(),'来場者用');
  await retry.click();
  await page.getByText(/最初の作成結果は未確認/).waitFor();
  assert.deepEqual(await writes(),[...pair,...pair]);
  await draft.click();
  await page.evaluate(now=>{Date.now=()=>now;},at+23*3600000);
  await b.click();
  await page.getByText(/再試行できる時間を過ぎました/).waitFor();
  await page.evaluate(now=>{Date.now=()=>now;},at+1000);
  await draft.click();
  assert.match(await b.innerText(),/再試行期限切れ/);
  await b.click();
  assert.equal(await retry.count(),0);
  assert.equal(await create.count(),0);
  assert.equal(await button('最近のリンクを確認').count(),1);
  if (worker) assert.equal(await page.evaluate(()=>document.activeElement.id),'url');
  assert.deepEqual(await writes(),[...pair,...pair]);

  // A first structured refusal is not an unresolved write, even after 23 h.
  await slug.fill('new');
  await title.fill('別件');
  assert.deepEqual([await url.inputValue(),await slug.inputValue(),await title.inputValue()],[same,'new','別件']);
  await create.click();
  await page.getByText(/競合/).waitFor();
  assert.equal(await button('最近のリンクを確認').count(),0);
  await page.evaluate(now=>{Date.now=()=>now;},at+24*3600000);
  await create.click();
  await page.getByText(/競合/).waitFor();
  assert.deepEqual(await writes(),[...pair,...pair,[4,same,'new','別件'],[5,same,'new','別件']]);
  assert.equal(await menu.getByRole('button',{name:/別件/}).count(),0);
}
