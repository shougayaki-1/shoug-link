import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serializePageExport } from '../src/features/links/list/page-export.ts';

const item = {
  id: 'synthetic-hidden-id', etag: 'synthetic-hidden-etag', revision: 3,
  title: 'タイトル', description: '備考,"引用"\n別行',
  shortUrl: 'https://short.test/example', destinationUrl: 'https://target.test/article?q=sample#fragment',
  status: 'active', isFavorite: false, startsAt: null, expiresAt: '2027-01-01T00:00:00.000Z',
  secretFixture: 'must-not-export',
};

test('JSON preserves explicit values and exact text but projects only approved user-visible fields', () => {
  const result = serializePageExport([item], 'json');
  assert.equal(result.filename, 'shoug-link-page.json');
  assert.deepEqual(JSON.parse(result.text), {
    schemaVersion: 1, scope: 'current-page', items: [{
      title:item.title, description:item.description, shortUrl:item.shortUrl, destinationUrl:item.destinationUrl,
      status:item.status, isFavorite:false, startsAt:null, expiresAt:item.expiresAt,
    }],
  });
  assert.equal(JSON.parse(serializePageExport([{ ...item, isFavorite: undefined }], 'json').text).items[0].isFavorite, null);
  for (const forbidden of [item.id, item.etag, item.secretFixture]) assert.ok(!result.text.includes(forbidden));
});

test('CSV encodes UTF-8 BOM, commas, quotes, line breaks and exact destination using a fixed projection', () => {
  const result = serializePageExport([item], 'csv');
  assert.equal(result.filename, 'shoug-link-page.csv');
  assert.equal(result.text.charCodeAt(0), 0xFEFF);
  assert.ok(result.text.endsWith('\r\n'));
  assert.ok(result.text.includes('"備考,""引用""\n別行"'));
  assert.ok(result.text.includes('"https://target.test/article?q=sample#fragment"'));
  assert.ok(result.text.includes('"active","false","","2027-01-01T00:00:00.000Z"'));
  for (const forbidden of [item.id, item.etag, item.secretFixture]) assert.ok(!result.text.includes(forbidden));
});

test('neutralizes formula prefixes before spreadsheet parsing; JSON preserves original text', () => {
  const malicious = ['=SUM(1,2)', '+1', '-2', '@A1', '   =A1', '\t=1', '\r\n=1', '\u200B=1',
    '＝SUM(1,2)', '＋1', '－2', '＠A1'];
  for (const title of malicious) {
    const {text}=serializePageExport([{...item,title}], 'csv');
    assert.ok(text.includes('"\'' + title.replaceAll('"','""') + '"'), JSON.stringify(title));
    assert.equal(JSON.parse(serializePageExport([{...item,title}], 'json').text).items[0].title, title);
  }
  assert.ok(serializePageExport([{...item,title:'正常な文字列'}], 'csv').text.includes('"正常な文字列"'));
});
