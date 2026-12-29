import assert from 'node:assert/strict';
import test from 'node:test';
import { planChange } from '../src/features/links/list/bulk-plan.ts';
import { fromJapanTime, japanTime } from '../src/features/links/editModel.ts';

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

test('a bulk end time is an exact JST instant and preserves start, publication state and limits', () => {
  const startsAt = fromJapanTime('2028-02-29T09:12');
  const expiresAt = fromJapanTime('2028-03-01T00:00:01.5');
  assert.equal(startsAt, '2028-02-29T00:12:00.000Z');
  assert.equal(expiresAt, '2028-02-29T15:00:01.500Z');
  assert.equal(japanTime(expiresAt), '2028-03-01T00:00:01.500');
  const item = { status: 'paused', startsAt, expiresAt: null };
  assert.deepEqual(planChange(item, 'expiry', expiresAt).patch, { expiresAt });
  assert.equal(planChange(item, 'expiry', startsAt).state, 'invalidPeriod');
  assert.equal(planChange(item, 'expiry', '2028-02-28T00:00:00.000Z').state, 'invalidPeriod');
  assert.equal(planChange(item, 'expiry', '').state, 'invalidPeriod');
  assert.equal(planChange(item, 'clearExpiry', '').state, 'unchanged');
  assert.equal(planChange({ ...item, expiresAt }, 'expiry', expiresAt).state, 'unchanged');
  assert.deepEqual(planChange({ ...item, expiresAt }, 'clearExpiry', '').patch, { expiresAt: null });
  assert.equal(planChange({ status: 'active' }, 'clearExpiry', '').state, 'unavailable');
  assert.equal(planChange({ ...item, status: 'deleted' }, 'expiry', expiresAt).state, 'unavailable');
  assert.deepEqual(planChange(item, 'resume', '').patch, { status: 'active' });
  assert.equal(planChange({ status:'paused', startsAt:null }, 'resume', '').state, 'unavailable');
  assert.equal(planChange({ ...item, status: 'active' }, 'resume', '').state, 'unchanged');
  assert.equal(planChange({ ...item, status: 'deleted' }, 'resume', '').state, 'unavailable');
  for (const value of ['', '2027-02-29T11:00', '2028-02-30T11:00:01', '2028-01-01T24:00',
    '2028-02-09T03:04Z', '2028-02-09T12:00+09:00', '10000-01-01T09:00']) {
    assert.equal(fromJapanTime(value), undefined);
  }
});
