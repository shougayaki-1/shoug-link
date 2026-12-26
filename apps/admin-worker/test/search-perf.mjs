// Run manually after the admin-worker build. No network or deployed database.
import assert from 'node:assert/strict';
import {setup} from './fixture.mjs';
import {seedSearch,folderId,linkId,tagId} from './search-fixture.mjs';

let close;
const {db,get}=setup({after:fn=>{close=fn;}});
try {
  seedSearch(db);
  const read=async params=>{
    const response=await get('/links?'+new URLSearchParams(params));
    assert.equal(response.status,200);
    return response.json();
  };
  const first=await read({});
  assert.ok(first.nextCursor);
  const expected={first:50,second:50,common:50,rare:1,miss:0,folder:50,tags:2,combined:10,
    note:1,tagName:50,oldest:50,updated:50};
  for (const [name,params] of Object.entries({
    first:{},second:{cursor:first.nextCursor},common:{q:'開発資料'},rare:{q:'ref-1177'},miss:{q:'存在しない'},
    folder:{folderId:folderId(2)},tags:{tagIds:[tagId(2),tagId(81)].join(',')},
    combined:{folderId:folderId(2),tagIds:tagId(2),favorite:'true'},
    note:{q:'読書メモ 1177'},tagName:{q:'特集230'},oldest:{sort:'oldest'},updated:{sort:'updated'},
  })) {
    const warm=await read(params);
    assert.equal(warm.items.length,expected[name],name);
    if(name==='note'||name==='rare') assert.equal(warm.items[0].id,linkId(1177));
    if(name==='oldest') assert.equal(warm.items[0].id,linkId(1));
    if(name==='tagName') assert.ok(warm.items.every(item=>item.tagIds.includes(tagId(230))));
    if(name==='second') assert.equal(new Set([...first.items,...warm.items].map(item=>item.id)).size,100);
    const times=[];
    for(let i=0;i<20;i++){
      const start=performance.now();
      const result=await read(params);
      times.push(performance.now()-start);
      assert.deepEqual(result,warm);
    }
    times.sort((a,b)=>a-b);
    console.log(name,warm.items.length,'rows',times[9].toFixed(2),'p50',times[18].toFixed(2),'p95 ms');
  }
} finally { close(); }
