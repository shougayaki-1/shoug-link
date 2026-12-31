import assert from 'node:assert/strict';
import { button, closeLink, pane } from './ui.mjs';

export async function exerciseCreateOptions({ page, db, origin, width }) {
  await page.goto(origin + '/');
  await page.locator('.sl-results[aria-busy=false]').waitFor();
  const create = page.getByRole('region', { name: 'リンクを短縮' });
  const options = page.getByRole('dialog', { name: '作成オプション' });
  const destinationUrl = 'https://target.test/optional?note=synthetic';
  const description = '発表資料\n当日の配布用';
  const title = '資料の共有';
  const slug = 'event-docs';
  const hostname = 'other-short.test';
  const domainId = db.prepare('SELECT id FROM domains WHERE hostname=?').get(hostname).id;
  const short = 'https://' + hostname + '/' + slug;
  const oneUse = width === 320;
  const attempts = [];
  const versions = [];
  function observe(request) {
    const { pathname } = new URL(request.url());
    if (pathname === '/internal/api/links' && request.method() === 'POST') {
      attempts.push({ body: request.postDataJSON(), key: request.headers()['idempotency-key'] });
    }
    if (pathname.endsWith('/versions/1')) versions.push(pathname);
  }
  page.on('request', observe);
  if (width === 320) {
    // Only the confirmation read is lost. Creation and replay go through the
    // signed Worker, so this checks real persistence and retry semantics.
    await page.route('**/internal/api/links/*/versions/1', route => route.fulfill({ status: 503 }), { times: 1 });
  }
  if (width !== 320) await create.getByLabel('リンク先URL').fill(destinationUrl);
  await button(create, '作成オプション').click();
  const modalUrl = options.getByLabel('リンク先URL', { exact: true });
  if (width === 320) {
    assert.ok(await button(options, '発行').isDisabled());
    await modalUrl.fill('not-a-url');
    assert.ok(await button(options, '発行').isDisabled());
    await modalUrl.fill(destinationUrl);
  } else assert.equal(await modalUrl.inputValue(), destinationUrl);
  await options.getByLabel('名前', { exact: true }).fill(title);
  await options.getByLabel('短縮名', { exact: true }).fill(slug);
  await options.getByText('短縮ドメイン', { exact: true }).click();
  await options.getByRole('combobox', { name: '使用するドメイン' }).selectOption({ label: hostname });
  await options.getByText(short, { exact: true }).waitFor();
  await options.getByRole('textbox', { name: '説明' }).fill(description);
  await options.getByText('フォルダ・タグ', { exact: true }).click();
  const folder = options.getByRole('combobox', { name: 'フォルダ' });
  await folder.selectOption({ label: '業務 / 資料' });
  const folderId = await folder.inputValue();
  const tags = ['確認済み', '共有'];
  for (const name of tags) await options.getByRole('checkbox', { name }).check();
  if (oneUse) await options.getByRole('checkbox', { name: /1回限定で作成/ }).check();
  const tagIds = tags.map(name => db.prepare('SELECT id FROM tags WHERE name=?').get(name).id).sort();
  assert.ok(await options.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.equal(attempts.length, 0);
  await button(options, '発行').click();
  await options.waitFor({ state: 'hidden' });
  assert.doesNotMatch(await create.innerText(), /当日の配布用/);
  if (width === 320) {
    await create.getByText(/作成時の設定を確認できません/).waitFor();
    await page.getByRole('listitem').getByText(title, { exact: true }).waitFor();
    assert.equal(await button(create, 'URLをコピー').count(), 0);
    assert.deepEqual(await page.evaluate(() => ({ ...sessionStorage })), { 'shoug-link-review-create': '1' });
    await button(create, '同じ操作を再試行').click();
  }
  await button(create, '詳細を開く').waitFor();
  page.off('request', observe);
  assert.equal(await create.getByLabel('短縮URL', { exact: true }).inputValue(), short);
  const matches = db.prepare('SELECT id,title,description,revision FROM links WHERE destination_url=?').all(destinationUrl);
  assert.equal(matches.length, 1);
  const { id } = matches[0];
  assert.deepEqual({ ...matches[0] }, { id, title, description, revision: 1 });
  assert.equal(db.prepare('SELECT folder_id FROM links WHERE id=?').get(id).folder_id, folderId);
  assert.equal(db.prepare('SELECT domain_id FROM public_urls WHERE link_id=? AND is_primary=1').get(id).domain_id, domainId);
  assert.deepEqual(db.prepare('SELECT tag_id FROM link_tags WHERE link_id=? ORDER BY tag_id').all(id).map(r => r.tag_id), tagIds);
  assert.equal(attempts.length, width === 320 ? 2 : 1);
  assert.ok(attempts[0].key);
  assert.deepEqual(attempts[0].body, { destinationUrl, title, slug, description, folderId, tagIds, domainId,
    ...(oneUse && { usageLimit: { maxCount: 1, requiresConfirmation: true } }) });
  if (oneUse) {
    const limit = db.prepare('SELECT max_count,requires_confirmation FROM link_usage_limits WHERE link_id=?').get(id);
    assert.deepEqual({ ...limit }, { max_count: 1, requires_confirmation: 1 });
  }
  assert.deepEqual(attempts[0], attempts.at(-1));
  assert.deepEqual(versions, attempts.map(() => '/internal/api/links/' + id + '/versions/1'));
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  await button(create, '詳細を開く').click();
  await pane(page).getByText('説明・タグ・公開期間', { exact: true }).click();
  assert.equal(await pane(page).getByRole('textbox', { name: '説明' }).inputValue(), description);
  assert.equal(await pane(page).getByRole('combobox', { name: 'フォルダ' }).inputValue(), folderId);
  for (const name of tags) assert.ok(await pane(page).getByRole('checkbox', { name }).isChecked());
  await closeLink(page);
}
