import {CoreError,accessOwnerCurrent,type AccessOwner} from '@shoug-link/core-db';
import {approvalDetails,type ApprovalDetails} from '@shoug-link/admin-contract/mcp-approval';
import {approvalPreview,type ApprovalPreview,type ApprovalPreviewDiff} from '@shoug-link/admin-contract/mcp-approval-preview';
import type {McpReply} from '@shoug-link/admin-contract/mcp';
import type {AdminD1} from './index.js';
import {readMcpApprovalDetails,type ApprovalConfig} from './mcp-approvals.js';

const clean=(v:string)=>v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ');
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const canonicalDate=(v:string|null)=>v===null?null:new Date(v).toISOString();
type Named={id:string;name:string};
const name=(n:Named)=>({id:n.id,name:clean(n.name)});
const tagIds=(v:Named[])=>v.map(n=>n.id).sort();
const tags=(v:Named[])=>[...v].sort((a,b)=>a.id.localeCompare(b.id)).map(name);

// No caller-provided proposal or before/after values are accepted. This pure
// projector is called only on the server's authoritative Web details. Do not
// spread or serialize details, even in diagnostic errors.
export function projectApprovalPreview(raw:ApprovalDetails):ApprovalPreview {
  const d=approvalDetails.parse(raw),{receipt:r,before:b,after:a,shortUrl}=d;
  if(r.status!=='pending')return approvalPreview.parse({receipt:r,target:null,changes:[]});
  if(!b||!a||!shortUrl)throw new CoreError('stale');
  const changes:ApprovalPreviewDiff[]=[];
  if(b.title!==a.title)changes.push({field:'title',before:clean(b.title),after:clean(a.title)});
  if(b.destinationUrl!==a.destinationUrl)changes.push({field:'destination',before:new URL(b.destinationUrl).hostname,
    after:new URL(a.destinationUrl).hostname,fullUrlInWeb:true});
  if(b.status!==a.status)changes.push({field:'status',before:b.status,after:a.status});
  if((b.folder?.id??null)!==(a.folder?.id??null))changes.push({field:'folder',before:b.folder?name(b.folder):null,after:a.folder?name(a.folder):null});
  if(!same(tagIds(b.tags),tagIds(a.tags)))changes.push({field:'tags',before:tags(b.tags),after:tags(a.tags)});
  if(canonicalDate(b.startsAt)!==canonicalDate(a.startsAt))changes.push({field:'startsAt',before:canonicalDate(b.startsAt),after:canonicalDate(a.startsAt)});
  if(canonicalDate(b.expiresAt)!==canonicalDate(a.expiresAt))changes.push({field:'expiresAt',before:canonicalDate(b.expiresAt),after:canonicalDate(a.expiresAt)});
  if(b.isFavorite!==a.isFavorite)changes.push({field:'isFavorite',before:b.isFavorite,after:a.isFavorite});
  return approvalPreview.parse({receipt:r,target:{shortUrl,title:clean(b.title)},changes});
}

export async function executeMcpApprovalPreview(db:AdminD1,o:AccessOwner,actorId:string,config:ApprovalConfig,id:string):Promise<McpReply> {
  try {
    if(!accessOwnerCurrent(o))return {ok:false,reason:'denied'};
    const details=await readMcpApprovalDetails(db,o,actorId,config,id);
    if(!accessOwnerCurrent(o))return {ok:false,reason:'denied'};
    const data=projectApprovalPreview(details);
    if(data.receipt.actionId!==id||new URL(data.receipt.approvalUrl).origin!==config.adminOrigin)return {ok:false,reason:'unavailable'};
    return {ok:true,data};
  }catch(error){
    if(error instanceof CoreError){
      if(error.code==='forbidden'||error.code==='auth-expired')return {ok:false,reason:'denied'};
      if(error.code==='not-found')return {ok:false,reason:'missing'};
      if(error.code==='stale')return {ok:false,reason:'conflict'};
    }
    return {ok:false,reason:'unavailable'};
  }
}
