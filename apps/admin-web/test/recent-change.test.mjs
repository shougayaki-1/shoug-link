import assert from 'node:assert/strict';
import test from 'node:test';
import {changeQuery,changeTarget,visibleChange} from '../src/features/links/list/recent-change.ts';

const row={id:'synthetic',revision:2,status:'active',shortUrl:'https://short.test/article',
  destinationUrl:'https://destination.test/private?data=fixture',title:'fixture',description:'private fixture'};
test('receipt follow-up keeps only the public row identity and selects its known list scope',()=>{
  const target=changeTarget(row);
  assert.deepEqual(target,{id:row.id,revision:2,shortUrl:row.shortUrl,status:'active'});
  assert.deepEqual(changeQuery(target),{q:row.shortUrl});
  assert.deepEqual(changeQuery({...target,status:'deleted'}),{q:row.shortUrl,status:'deleted'});
  assert.equal(changeTarget({...row,shortUrl:row.shortUrl+'?x=1'}),undefined);
});
test('only current results for the same row and URL retire a change prompt',()=>{
  const target=changeTarget(row);
  assert.ok(visibleChange(target,[row]));
  assert.ok(visibleChange(target,[{...row,revision:3}]));
  assert.equal(visibleChange(target,[{...row,revision:1}]),false);
  assert.equal(visibleChange(target,[{...row,id:'different'}]),false);
  assert.equal(visibleChange(target,[{...row,shortUrl:'https://other.test/article'}]),false);
  assert.equal(visibleChange(target,[]),false);
});
