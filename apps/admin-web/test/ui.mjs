// Interact only through the entry points offered to a user at this width.
// In particular, don't poke a checkbox hidden behind the phone's select mode.
export const button = (root, name) => root.getByRole('button', { name, exact: true });
export const pane = page => page.locator('aside[aria-labelledby="detail-heading"]');

export async function openLink(page, row) {
  await row.getByRole('button', { name: / の詳細（/ }).click();
  await pane(page).waitFor();
  return pane(page);
}

export async function closeLink(page) {
  await pane(page).getByRole('button', { name: /^(詳細を閉じる|一覧に戻る)$/ }).click();
  await pane(page).waitFor({ state: 'detached' });
}

export async function rowCommand(page, row, name) {
  await row.getByRole('button', { name: / の操作$/ }).click();
  await button(page.getByRole('dialog'), name).click();
}

export async function openTool(page, row, name) {
  const detail = pane(page);
  if (!await detail.isVisible()) await openLink(page, row);
  const summary = detail.getByText('その他の操作', { exact: true });
  if (!await summary.evaluate(el => el.parentElement.open)) await summary.click();
  await button(detail, name).click();
}

export async function manage(page, name) {
  if (page.viewportSize().width < 1200 || !await page.getByRole('navigation', { name: 'メイン' }).count()) {
    await button(page, '設定').click();
  }
  await page.getByRole('link', { name, exact: true }).click();
}

export async function startImport(page) {
  if (page.viewportSize().width < 1200 || !await page.getByRole('navigation', { name: 'メイン' }).count()) {
    await button(page, '設定').click();
  }
  await button(page, 'インポート').click();
  return page.getByRole('dialog', { name: 'インポート' });
}

export async function creationOptions(page, password = false) {
  await button(page, '作成オプション').click();
  const options = page.getByRole('dialog', { name: '作成オプション' });
  if (password) await options.getByRole('checkbox', { name: 'パスワードで保護して作成' }).check();
  await options.getByRole('checkbox', { name: /1回限定で作成/ }).check();
  await button(options, '下書きに戻る').click();
}

export async function toggleFavorite(page, row) {
  if (page.viewportSize().width < 680) {
    await row.getByRole('button', { name: / の操作$/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: /お気に入り(に追加|から解除)/ }).click();
  } else await row.getByRole('button', { name: /お気に入り(に追加|から解除)/ }).click();
}
