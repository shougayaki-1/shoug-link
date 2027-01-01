import type {McpServer,CallToolResult} from '@modelcontextprotocol/server';
import {registerAppResource,registerAppTool,RESOURCE_MIME_TYPE} from '@modelcontextprotocol/ext-apps/server';
import {providerInvocation,type McpReply} from '@shoug-link/admin-contract/mcp';
import {approvalCardTool,approvalCardResource,approvalPreviewInput,approvalPreview,checkedPreview} from './approval-card-model.js';
import {approvalCardHtml} from './approval-card-html.js';
const text=(status:string,url:string)=>({type:'text' as const,text:'変更申請：'+status+'。独立した本人確認・承認または却下を行う正規管理画面：'+url});
export function registerApprovalCard(server:McpServer,invoke:((input:unknown)=>Promise<McpReply>)|undefined,oauthToken:string|undefined,adminOrigin:string|undefined) {
  if(!adminOrigin||!['https://link.shoug.org','https://link-dev.shoug.org'].includes(adminOrigin))return;
  registerAppResource(server,'Shoug Link 変更内容確認',approvalCardResource,{description:'変更申請と独立Web承認への導線',mimeType:RESOURCE_MIME_TYPE},async()=>({contents:[{
    uri:approvalCardResource,mimeType:RESOURCE_MIME_TYPE,text:approvalCardHtml,
    _meta:{ui:{csp:{connectDomains:[],resourceDomains:[],frameDomains:[],baseUriDomains:[]},permissions:{}},
      'openai/widgetCSP':{connect_domains:[],resource_domains:[],redirect_domains:[adminOrigin]}},
  }]}));
  registerAppTool(server,approvalCardTool,{
    title:'変更の承認カードを表示',description:'Read the exact stored proposal’s safe preview and current status. Show the owner the independent authenticated management Web approval link. Never approves, rejects, or applies the change; the full destination URL is only shown in the management Web.',
    inputSchema:approvalPreviewInput,outputSchema:approvalPreview,annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    _meta:{ui:{resourceUri:approvalCardResource,visibility:['model','app']},securitySchemes:[{type:'oauth2',scopes:['mcp:read','mcp:propose']}]},
  },async args=>{
    const fail=():CallToolResult=>({isError:true,content:[{type:'text',text:'申請内容を確認できません。接続・権限をご確認ください。'}]});
    try{
      if(!invoke||!oauthToken||!approvalPreviewInput.safeParse(args).success)return fail();
      const answer=await invoke(providerInvocation.parse({tool:'get_pending_action_preview',args,oauthToken}));
      const p=answer.ok?checkedPreview(answer.data,args.actionId,adminOrigin):null;
      if(!p)return fail();
      const labels={pending:'本人の承認待ち',applied:'反映済み',rejected:'却下済み',expired:'期限切れ',stale:'古い版'};
      return {structuredContent:p,content:[text(labels[p.receipt.status],p.receipt.approvalUrl),{type:'text',text:JSON.stringify(p)}]};
    }catch{return fail();}
  });
}
