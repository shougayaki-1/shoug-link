import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { operationsReport, syntheticExample } from '../../../packages/core-db/scripts/operations-report.mjs';

test('read the offline operations sheet at desktop and narrow text-expanded mobile widths',async t=>{
  const now=Date.parse('2026-12-30T10:00:00Z');
  const {html}=operationsReport(syntheticExample(now),now);
  const browser=await (process.env.SHOUG_WORKSPACE_BROWSER==='webkit'?webkit:chromium).launch();
  t.after(()=>browser.close());
  for (const width of [1280,320]){
    const page=await browser.newPage({viewport:{width,height:844},colorScheme:width===320?'dark':'light'});
    const requests=[];
    await page.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
    await page.setContent(html);
    if (width===320) await page.locator('html').evaluate(el=>el.style.fontSize='125%');
    assert.equal(await page.getByRole('heading',{level:1,name:'Shoug Link 運用点検票'}).count(),1);
    assert.ok(await page.getByText('合成例 — 実際の稼働状況ではありません',{exact:true}).isVisible());
    const backup=page.getByRole('region',{name:'バックアップ'});
    assert.ok(await backup.getByText('期限超過',{exact:true}).isVisible());
    assert.ok(await backup.getByText(/最新取得の未確認項目：外部複製/).isVisible());
    const usage=page.getByRole('region',{name:'D1 使用量'});
    assert.ok(await usage.getByText(/総上限の少なくとも 95%（P1）/).isVisible());
    assert.ok(await usage.getByText('残量：5 行',{exact:true}).isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await page.getByRole('button').count(),0);
    assert.equal(await page.getByRole('link').count(),0);
    assert.deepEqual(requests,[]);
    await page.close();
  }
});
