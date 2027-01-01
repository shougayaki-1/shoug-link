import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectApprovalPreview} from '../dist/mcp-approval-preview.js';
import {approvalPreview} from '@shoug-link/admin-contract/mcp-approval-preview';
const actionId='00000000-0000-7000-8000-000000000001',linkId='00000000-0000-7000-8000-000000000002';
const a='00000000-0000-7000-8000-000000000003',b='00000000-0000-7000-8000-000000000004';
const receipt={actionId,linkId,expectedRevision:7,kind:'edit',status:'pending',expiresAt:'2027-01-01T05:30:00.000Z',appliedRevision:null,
  approvalUrl:'https://link-dev.shoug.org/approvals/'+actionId};
const settings={title:'合成リンク',destinationUrl:'https://example.test/private-path?token=fixture-only#private-fragment',
  status:'active',folder:{id:a,name:'同名'},tags:[{id:a,name:'分類'}],startsAt:'2027-01-01T01:00:00.000Z',expiresAt:null,isFavorite:false};
const data={receipt,shortUrl:'https://s-dev.shoug.org/fixture-preview',before:settings,after:{...settings,title:'新しい合成リンク',
 destinationUrl:'https://example.test/changed-private?token=fixture-other',folder:{id:b,name:'同名'},tags:[{id:b,name:'分類'}],startsAt:'2027-01-01T01:00:00.001Z',isFavorite:true}};

test('stored changes project exactly without either destination path, query or fragment',()=>{
 const preview=projectApprovalPreview(data);
 assert.equal(preview.target.shortUrl,data.shortUrl);
 const rows=new Map(preview.changes.map(c=>[c.field,c]));
 assert.deepEqual(rows.get('destination'),{field:'destination',before:'example.test',after:'example.test',fullUrlInWeb:true});
 assert.equal(rows.get('folder').before.id,a);assert.equal(rows.get('folder').after.id,b);
 assert.equal(rows.get('tags').before[0].id,a);assert.equal(rows.get('tags').after[0].id,b);
 assert.notEqual(rows.get('startsAt').before,rows.get('startsAt').after);
 const encoded=JSON.stringify(preview);
 for(const phrase of ['private-path','changed-private','fixture-only','fixture-other','private-fragment','destinationUrl'])assert.ok(!encoded.includes(phrase));
 assert.equal(approvalPreview.safeParse({...preview,raw:data}).success,false);
 assert.equal(approvalPreview.safeParse({...preview,changes:[{field:'destination',before:'https://example.test/path?x=1',after:'example.test',fullUrlInWeb:true}]}).success,false);
});
test('terminal records retain only the authenticated receipt even if passed detail data',()=>{
 for(const status of ['applied','rejected','expired','stale']){
  const p=projectApprovalPreview({...data,receipt:{...receipt,status,appliedRevision:status==='applied'?8:null}});
  assert.equal(p.target,null);assert.deepEqual(p.changes,[]);assert.equal(p.receipt.status,status);
  assert.equal(approvalPreview.safeParse({...p,target:{shortUrl:data.shortUrl,title:'old'}}).success,false);
 }
});
test('raw comparison does not hide a real title difference; unsafe controls normalized only for display',()=>{
 const d=projectApprovalPreview({...data,before:{...settings,title:'same\u0001'},after:{...settings,title:'same '}});
 assert.deepEqual(d.changes,[{field:'title',before:'same ',after:'same '}]);
});
test('missing or unexpected pending detail fails closed',()=>{
 assert.throws(()=>projectApprovalPreview({...data,before:null}));
 assert.throws(()=>projectApprovalPreview({...data,shortUrl:'https://example.test/path/other'}));
});
