import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preview } from '../src/features/links/import/model.ts';
import { serializePageExport } from '../src/features/links/list/page-export.ts';
import { matchDestinations, selectRows } from '../src/features/links/import/matches.ts';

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

test('grouped input keeps document-wide identity, source rows and hard limits in all formats', () => {
  const urls=Array.from({length:1000},(_,i)=>'https://example.test/doc/'+i);
  urls[20]='https://EXAMPLE.test:443/doc/0';
  urls[999]=urls[7];
  const samples = [
    ['text', values=>values.join('\n\n'),3,41],
    ['json', values=>JSON.stringify(values),2,21],
    ['csv', values=>'destinationUrl,description\r\n'+values.map(url=>url+',"two\nlines"').join('\r\n'),4,42],
  ];
  for (const [format,serialize,line2,line21] of samples) {
    const input=serialize(urls);
    const [prompt]=preview(input,format);
    assert.equal(prompt.state,'invalid');
    assert.equal(prompt.splitCount,1000);
    const rows=preview(input,format,false,true);
    assert.equal(rows.length,1000);
    assert.equal(new Set(rows.map(row=>row.key)).size,1000);
    assert.equal(rows[1].line,line2);
    assert.equal(rows[20].line,line21);
    assert.deepEqual(rows.filter(row=>row.state!=='ready').map(row=>row.state),['duplicate','duplicate']);
    const excess=preview(serialize([...urls,urls[0]]),format,false,true);
    assert.deepEqual(excess.map(row=>row.state),['invalid']);
    assert.equal(excess[0].splitCount,undefined);
    assert.deepEqual(preview(input+' '.repeat(82_001),format,false,true).map(row=>row.state),['invalid']);
  }
  const broken='destinationUrl,title\n'+urls.slice(0,20).map(url=>url+',name').join('\n')+'\n"unterminated';
  assert.deepEqual(preview(broken,'csv',false,true).map(row=>row.state),['invalid']);
});

test('duplicate JSON names cannot replace a restriction, destination or whole document', () => {
  for (const text of [
    '[{"destinationUrl":"https://a.test","status":"paused","status":"active"}]',
    '[{"destinationUrl":"https://a.test","destination\\u0055rl":"https://b.test"}]',
    '{"schemaVersion":1,"items":[],"it\\u0065ms":["https://b.test"]}',
    '[{"destinationUrl":"https://a.test","title":{"a":"x","a":"y"}}]',
  ]) {
    const rows = preview(text,'json');
    assert.equal(rows.length,1);
    assert.equal(rows[0].state,'invalid');
    assert.match(rows[0].reason,/重複/);
    assert.doesNotMatch(JSON.stringify(rows),/\.test/);
  }
  const title = '資料：「:」\\"見出し": https://example.test/';
  const [row] = preview(JSON.stringify([{destinationUrl:'https://a.test',title}]),'json',true);
  assert.equal(row.title,title);
});

test('a name is opt-in, single-line and bounded, without undoing spreadsheet protection', () => {
  const item = {destinationUrl:'https://example.test/',status:'active',shortUrl:'https://short.test/keep',
    title:'=1+1,"資料"',description:'original description'};
  for (const format of ['csv','json']) {
    const input = serializePageExport([item],format).text;
    assert.equal(preview(input,format)[0].title,undefined);
    const [named] = preview(input,format,true);
    assert.equal(named.title,(format==='csv' ? "'" : '')+item.title);
    assert.doesNotMatch(JSON.stringify(named),/original description|short\.test/);
  }
  for (const title of [123, ['name'], 'a\nb', 'x\u0000y', '名'.repeat(513)]) {
    const input = JSON.stringify([{...item,title}]);
    assert.equal(preview(input,'json',true)[0].state,'invalid');
    assert.equal(preview(input,'json')[0].state,'ready');
  }
  const rows = preview('destinationUrl,title\nhttps://example.test,  説明  \nhttps://two.test,','csv',true);
  assert.equal(rows[0].title,'説明');
  assert.equal(rows[1].title,undefined);
});

test('deduplication never sends input URLs and compares the full destination across all non-trash pages',async()=>{
  const rows = preview(['https://EXAMPLE.test:443/?a=1#x','https://example.test/?a=2#x',
    'https://example.test/?a=1#y','https://example.test/?a=1#x','invalid'].join('\n'));
  const row = (id,status) => ({id,revision:1,etag:'"sl-'+id+'-v1"',status,
    destinationUrl:'https://EXAMPLE.test?a=1#x',shortUrl:'https://short.test/'+id});
  const queries = [], counts = [];
  const list = async query => {
    queries.push(query);
    return query.cursor ? {items:[row('b','paused'),row('c','active')],nextCursor:null}
      : {items:[row('a','paused')],nextCursor:'next'};
  };
  const matches = await matchDestinations(list,rows,new AbortController().signal,n=>counts.push(n));
  assert.deepEqual(queries,[{limit:200},{limit:200,cursor:'next'}]);
  assert.deepEqual(counts,[1,3]);
  assert.deepEqual([...matches],[[rows[0].key,{active:1,paused:2}]]);
  const selected = selectRows(rows,new Set([rows[1].key]),matches);
  assert.deepEqual(selected.map(r=>r.state),['existing','skipped','ready','duplicate','invalid']);
  assert.equal(selected[2].key,rows[2].key);
  assert.equal(rows[0].state,'ready');
  assert.equal(rows[1].state,'ready');
});
