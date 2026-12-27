import assert from 'node:assert/strict';
import test from 'node:test';
import { planChange } from '../src/features/links/list/bulk-plan.ts';

test('bulk tags preserve per-link sets, skip unchanged rows and never replace unknown values',()=>{
  const row={status:'paused',tagIds:['b','d'],folderId:'root'};
  assert.deepEqual(planChange(row,'add','c').patch,{tagIds:['b','c','d']});
  assert.deepEqual(planChange(row,'remove','d').patch,{tagIds:['b']});
  assert.deepEqual(row.tagIds,['b','d']);
  assert.equal(planChange(row,'remove','c').state,'unchanged');
  assert.equal(planChange(row,'add','b').state,'unchanged');
  assert.equal(planChange({status:'active'},'add','a').state,'unavailable');
  assert.equal(planChange({...row,tagIds:Array.from({length:50},(_,n)=>String(n))},'add','x').state,'full');
  assert.equal(planChange(row,'move','root').state,'unchanged');
  assert.deepEqual(planChange(row,'move','none').patch,{folderId:null});
  assert.deepEqual(planChange(row,'move','nested').patch,{folderId:'nested'});
  assert.equal(planChange({status:'active'},'move','none').state,'unavailable');
  assert.equal(planChange(row,'pause','').state,'unchanged');
  assert.equal(planChange({...row,status:'deleted'},'trash','').state,'unavailable');
});
