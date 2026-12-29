import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preview } from '../src/features/links/import/model.ts';
import { serializePageExport } from '../src/features/links/list/page-export.ts';

test('plain text keeps line numbers and full destinations, with one stable key per preview row', () => {
  const rows = preview('  https://EXAMPLE.test:443  \r\n\nhttps://example.test/\rhttps://example.test/?a=1#hash\nftp://example.test');
  assert.deepEqual(rows.map(row => [row.line, row.state]), [
    [1, 'ready'], [3, 'duplicate'], [4, 'ready'], [5, 'invalid'],
  ]);
  assert.equal(rows[2].url, 'https://example.test/?a=1#hash');
  assert.equal(new Set(rows.map(row => row.key)).size, rows.length);
  assert.equal(rows[3].url, '');
});

test('page exports round-trip destinations without turning restricted links into active links', () => {
  const item = {
    destinationUrl: 'https://example.test/a,b?keep=yes#part', shortUrl: 'https://short.test/a',
    title: '=1+1,"資料"\r\n続き', description: '説明', status: 'active',
  };
  const items = [item, { ...item, status: 'paused' }, { ...item, status: 'deleted' },
    { ...item, startsAt: '2027-01-01T00:00:00.000Z' }, { ...item, expiresAt: '2027-01-02T00:00:00.000Z' }, item];
  for (const format of ['csv', 'json']) {
    const rows = preview(serializePageExport(items, format, 'selection').text, format);
    assert.deepEqual(rows.map(row => row.state), ['ready', 'invalid', 'invalid', 'invalid', 'invalid', 'duplicate']);
    assert.equal(rows[0].url, item.destinationUrl);
    assert.equal(rows[1].line, format === 'csv' ? 4 : 2);
    assert.ok(rows[1].reason);
    assert.doesNotMatch(JSON.stringify(rows), /1\+1|short\.test/);
  }
});

test('malformed CSV never reinterprets quoted lines as separate public destinations', () => {
  for (const input of [
    'destinationUrl,destinationUrl\nhttps://a.test,https://b.test',
    'destinationUrl,password\nhttps://a.test,sample',
    'destinationUrl\nhttps://a.test\n"unterminated\nhttps://b.test',
    'destinationUrl\n"https://a.test"junk',
    'destinationUrl,title\nhttps://a.test',
    'destinationUrl\n=HYPERLINK("https://a.test")',
  ]) {
    const rows = preview(input, 'csv');
    assert.deepEqual(rows.map(row => row.state), ['invalid']);
    assert.ok(rows[0].reason);
  }
});

test('JSON keeps valid rows beside bad entries and excludes unknown restrictions and sensitive errors', () => {
  const input = ['https://example.test', {destinationUrl:'https://EXAMPLE.test/'}, null,
    {destinationUrl:'https://u:secret@example.test'}, {destinationUrl:'https://a.test', usageLimit:1}];
  const rows = preview(JSON.stringify(input), 'json');
  assert.deepEqual(rows.map(row => row.state), ['ready','duplicate','invalid','invalid','invalid']);
  assert.doesNotMatch(JSON.stringify(rows), /secret/);
  for (const broken of ['{', '{"schemaVersion":2,"items":["https://example.test"]}']) {
    assert.equal(preview(broken, 'json')[0].state, 'invalid');
  }
});

test('oversized inputs cannot partially enqueue the first rows', () => {
  const urls = Array.from({length: 21}, (_, i) => 'https://example.test/' + i);
  assert.equal(preview(urls.slice(0, 20).join('\n')).length, 20);
  for (const [text, format] of [[urls.join('\n'), 'text'], [JSON.stringify(urls), 'json'],
    ['destinationUrl\n' + urls.join('\n'), 'csv'], ['https://example.test/' + ' '.repeat(82_000), 'text']]) {
    assert.deepEqual(preview(text, format).map(row => row.state), ['invalid']);
  }
});
