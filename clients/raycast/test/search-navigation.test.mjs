import assert from 'node:assert/strict';
import test from 'node:test';
import { recentQuery, resetSearchTitle } from '../src/searchNavigation.ts';

test('Raycast recent and favorite reset clear ordinary query, cursors and exact-mode without changing the command',()=>{
  for(const search of [
    {query:'合成資料',trail:[],primary:false},
    {query:'',trail:['second'],primary:false},
    {query:'https://short.test/demo',trail:['third'],primary:true},
  ]){
    assert.equal(resetSearchTitle(search,false),'検索条件を解除して最近のリンクへ');
    assert.equal(resetSearchTitle(search,true),'検索条件を解除してお気に入り一覧へ');
    assert.deepEqual(recentQuery(),{query:'',trail:[],primary:false});
    assert.notEqual(recentQuery(),recentQuery());
    assert.notEqual(recentQuery().trail,recentQuery().trail);
  }
  assert.equal(resetSearchTitle(recentQuery(),false),null);
  assert.equal(resetSearchTitle(recentQuery(),true),null);
});
