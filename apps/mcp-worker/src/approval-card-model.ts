import {approvalReceipt,type ApprovalReceipt} from '@shoug-link/admin-contract/mcp-approval';
import {approvalPreview,approvalPreviewInput,type ApprovalPreview} from '@shoug-link/admin-contract/mcp-approval-preview';
export {approvalPreview,approvalPreviewInput,type ApprovalPreview};
export const approvalCardTool='show_pending_approval';
export const approvalCardResource='ui://shoug-link/approval-card.html';
// Only the two already operated Shoug Link Web management origins. The path,
// no query/credentials/fragment, and UUID binding are validated by the receipt.
export function checkedApprovalReceipt(value:unknown):ApprovalReceipt|null {
  const r=approvalReceipt.safeParse(value);
  if(!r.success)return null;
  const u=new URL(r.data.approvalUrl);
  return ['https://link.shoug.org','https://link-dev.shoug.org'].includes(u.origin)?r.data:null;
}
export function matchedApprovalRevision(first:ApprovalReceipt,other:ApprovalReceipt){
  return first.actionId===other.actionId&&first.linkId===other.linkId&&first.expectedRevision===other.expectedRevision&&
    first.kind===other.kind&&first.expiresAt===other.expiresAt&&first.approvalUrl===other.approvalUrl;
}
export function checkedPreview(value:unknown,actionId:string,adminOrigin?:string){
  const parsed=approvalPreview.safeParse(value);
  if(!parsed.success)return null;
  const r=checkedApprovalReceipt(parsed.data.receipt);
  if(!r||r.actionId!==actionId||(adminOrigin&&new URL(r.approvalUrl).origin!==adminOrigin))return null;
  return parsed.data;
}
