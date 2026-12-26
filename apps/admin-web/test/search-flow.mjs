import assert from 'node:assert/strict';
import {folderId,seedSearch,tagId} from '../../admin-worker/test/search-fixture.mjs';

export async function searchFlow({page,db,origin}) {
  seedSearch(db);
  const folder=folderId(2),tag=tagId(2);
  await page.goto(origin+'/?folderId='+folder+'&tagIds='+tag);
  const form=page.getByRole('form',{name:'リンクの検索'});
  const order=form.getByRole('combobox',{name:'並び順'});
  const rows=page.getByRole('region',{name:'リンク一覧'}).getByRole('listitem');
  const pager=page.getByRole('navigation',{name:'一覧のページ'});
  const selected=form.getByRole('checkbox',{name:'特集002',exact:true});
  await selected.waitFor();
  assert.ok(await selected.isChecked());
  const apply=async value=>{
    await order.selectOption(value);
    await form.getByRole('button',{name:'検索',exact:true}).click();
    await page.waitForURL(url=>url.searchParams.get('sort')===value);
  };
  const slugs=()=>rows.evaluateAll(items=>items.map(item=>item.querySelector('span[dir="ltr"]').textContent.split('/').pop()));
  const expected=db.prepare(`SELECT p.normalized_slug AS slug FROM links l
    JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1 JOIN link_tags t ON t.link_id=l.id
    WHERE l.status<>'deleted' AND l.folder_id=? AND t.tag_id=?
    ORDER BY l.updated_at DESC,l.id DESC LIMIT 100`).all(folder,tag).map(r=>r.slug);
  assert.equal(expected.length,100);
  await apply('updated');
  await page.getByText('1ページ目・50件（更新が新しい順）',{exact:true}).waitFor();
  assert.deepEqual(await slugs(),expected.slice(0,50));
  await rows.first().getByRole('checkbox').check();
  await page.getByText('選択したリンクを保存（1件）').waitFor();
  await pager.getByRole('button',{name:'次へ'}).click();
  await page.getByText('2ページ目・50件（更新が新しい順）',{exact:true}).waitFor();
  assert.deepEqual(await slugs(),expected.slice(50));
  assert.equal(await rows.getByRole('checkbox',{checked:true}).count(),0);
  assert.equal(new URL(page.url()).searchParams.has('cursor'),false);
  await apply('oldest');
  await page.getByText('1ページ目・50件（古い順）',{exact:true}).waitFor();
  assert.equal((await slugs())[0],'ref-1');
  assert.equal(await form.getByRole('combobox',{name:'フォルダ'}).inputValue(),folder);
  assert.ok(await selected.isChecked());
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
}
