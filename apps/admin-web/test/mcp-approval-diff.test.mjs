import assert from 'node:assert/strict';
import test from 'node:test';
import {approvalDiff} from '../src/features/approvals/approval-diff.ts';
const a='00000000-0000-7000-8000-000000000001',b='00000000-0000-7000-8000-000000000002';
const before={title:'',destinationUrl:'https://example.test/',status:'active',folder:{id:a,name:'同名'},tags:[{id:a,name:'タグ'}],
 startsAt:'2027-01-01T00:00:00.000Z',expiresAt:null,isFavorite:false};
test('approval diff preserves the exact identity, title and sub-second period changes',()=>{
 const after={...before,title:'（空欄）',folder:{id:b,name:'同名'},tags:[{id:b,name:'タグ'}],startsAt:'2027-01-01T00:00:00.001Z'};
 const changes=approvalDiff(before,after);
 assert.deepEqual(changes.map(r=>r[0]),['名前','フォルダ','タグ','開始']);
 for(const [,old,next]of changes)assert.notEqual(old,next);
 assert.match(changes.find(r=>r[0]==='フォルダ')[1],new RegExp(a));assert.match(changes.find(r=>r[0]==='フォルダ')[2],new RegExp(b));
 assert.match(changes.find(r=>r[0]==='開始')[2],/001/);
 assert.deepEqual(approvalDiff(before,{...before}),[]);
});
