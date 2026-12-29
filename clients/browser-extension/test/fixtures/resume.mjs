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

export async function verifyNamedResults(page,worker,decodeQR) {
  const button=name=>page.getByRole('button',{name,exact:true});
  const menu=page.getByRole('region',{name:'入力を戻す'});
  const name=page.locator('#title');
  const label=page.getByText(/^送信した名前/);
  const destination='https://chosen.test/selected';
  const east='会場案内'+'X'.repeat(506)+'東口';
  const west='会場案内  <西口>';
  const slugs=[null,null,'meet02','meet03','meet04'];
  const url=slug=>'https://short.test/'+slug;
  await name.waitFor();
  if (worker) {
    await worker.evaluate(slugs=>{globalThis.createdSlugs=slugs;},slugs);
    await page.setViewportSize({width:320,height:550});
  } else await page.evaluate(slugs=>{
    window.replies=slugs.map(slug=>slug ? {kind:'created',shortUrl:'https://short.test/'+slug}
      : {kind:'error',error:'未確認',uncertain:true});
  },slugs);
  const retry=button('同じ内容で再試行');
  const create=button('短縮URLを作成');
  await page.locator('#url').fill(destination);
  await page.locator('#slug').fill('');
  for (const title of [east,west]) {
    await name.fill(' '+title+' ');
    await create.click();
    await retry.waitFor();
    assert.equal(await label.count(),0);
  }
  await name.fill('書きかけの別件');
  for (const [title,slug,suffix] of [[east,'meet02',/未確認.*東口/],[west,'meet03',/未確認.*西口/]]) {
    await menu.getByRole('button',{name:suffix}).click();
    assert.equal(await name.inputValue(),title);
    assert.equal(await label.count(),0);
    await retry.click();
    await button('別のURLを短縮').waitFor();
    assert.equal(await label.count(),1);
    if (worker) {
      const result=page.locator('section').filter({has:label});
      assert.equal(await result.locator('.url').innerText(),url(slug));
      if (title===east) {
        await page.evaluate(()=>{document.documentElement.style.fontSize='17.5px';});
        assert.ok(await result.locator('summary bdi').evaluate(el=>
          el.innerText.endsWith('東口') && el.scrollWidth<=el.clientWidth));
        await result.locator('summary').click();
        assert.equal(await result.locator('details > bdi').innerText(),title);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
        await result.locator('summary').click();
        await button('検索・最近のリンク').click();
        await page.getByRole('searchbox').fill('検索中の別件');
        assert.equal(await label.count(),0);
        await button('リンクを短縮').click();
        await label.waitFor();
        assert.equal(await result.locator('details > bdi').textContent(),title);
      } else assert.equal(await result.locator('.sent-title').innerText(),title);
      assert.doesNotMatch(await result.innerText(),/書きかけの別件|検索中の別件/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
      await button('QRコード').click();
      assert.equal(await decodeQR(page),url(slug));
      await button('コピー').click();
      await page.getByText('短縮URLをコピーしました。').waitFor();
      assert.equal(await page.evaluate(()=>globalThis.copied),url(slug));
      assert.equal(await decodeQR(page),url(slug));
    } else {
      assert.equal(await label.textContent(),'送信した名前 '+title);
      await button('短縮URLをコピー').click();
      assert.equal(await page.evaluate(()=>window.copies.at(-1)),url(slug));
    }
  }
  await button('別のURLを短縮').click();
  if (worker) await page.evaluate(()=>{document.documentElement.style.fontSize='';});
  await page.locator('#url').fill(destination);
  await name.fill('   ');
  await create.click();
  await button('別のURLを短縮').waitFor();
  assert.equal(await label.count(),0);
  assert.ok((await page.locator('body').innerText()).includes(url('meet04')));
  const sent=await (worker ?? page).evaluate(()=>{
    const writes=globalThis.calls?.filter(c=>c.kind==='create') ?? globalThis.trace.filter(c=>c[0]==='POST').map(c=>c[1]);
    return writes.slice(-5).map(c=>[c.destinationUrl,c.slug,c.title]);
  });
  assert.deepEqual(sent,[east,west,east,west,undefined].map(value=>[destination,undefined,value]));
}
