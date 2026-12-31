export async function disclose(page,name) {
  const details=page.locator('details[data-analytics-disclosure="'+name+'"]');
  await details.waitFor();
  if (await details.getAttribute('open')===null) await details.locator(':scope > summary').click();
  // Toggle events mount the detail content; ensure the browser reflects open state.
  await page.locator('details[data-analytics-disclosure="'+name+'"][open]').waitFor();
  await details.locator(':scope > :not(summary)').first().waitFor();
}
