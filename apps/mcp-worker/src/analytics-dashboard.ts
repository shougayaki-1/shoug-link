import type {McpServer,CallToolResult} from '@modelcontextprotocol/server';
import {registerAppResource,registerAppTool,RESOURCE_MIME_TYPE} from '@modelcontextprotocol/ext-apps/server';
import {providerInvocation,type McpReply} from '@shoug-link/admin-contract/mcp';
import {dashboardTool,dashboardResource,dashboardInput,dashboardOutput,reportFor,summarize} from './analytics-dashboard-model.js';
import {analyticsHtml} from './analytics-dashboard-html.js';

export function registerAnalyticsDashboard(server:McpServer,invoke?:((input:unknown)=>Promise<McpReply>),oauthToken?:string) {
  registerAppResource(server,'Shoug Link アクセス分析',dashboardResource,{description:'アクセス分析ダッシュボード',mimeType:RESOURCE_MIME_TYPE},async()=>({contents:[{
    uri:dashboardResource,mimeType:RESOURCE_MIME_TYPE,text:analyticsHtml,
    _meta:{ui:{csp:{connectDomains:[],resourceDomains:[],frameDomains:[],baseUriDomains:[]},permissions:{}}},
  }]}));
  registerAppTool(server,dashboardTool,{
    title:'アクセス分析をグラフで表示',
    description:'Display an interactive chart of verified daily redirect estimates for the inclusive JST period (at most 90 days). Supply id for one link or omit for overview. Use for a visual dashboard; the existing get_* analytics tools remain useful for plain data. The view can request only read-only analytics tools for its period and ranking. Unknown counts are not zero.',
    inputSchema:dashboardInput,outputSchema:dashboardOutput,
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    _meta:{ui:{resourceUri:dashboardResource,visibility:['model','app']},securitySchemes:[{type:'oauth2',scopes:['mcp:read','mcp:analytics']}]},
  },async args=>{
    const failure=():CallToolResult=>({isError:true,content:[{type:'text',text:'分析を取得できません。接続と期間を確認してください。'}]});
    try {
      if(!invoke||!oauthToken||!dashboardInput.safeParse(args).success)return failure();
      const {id,...range}=args;
      const result=await invoke(providerInvocation.parse({tool:id?'get_link_analytics':'get_analytics_overview',args:id?{id,...range}:range,oauthToken}));
      if(!result.ok)return failure();
      const data=reportFor(result.data,args);
      if(!data)return failure();
      const s=summarize(data),amount=s.clicks===null?'件数不明':s.clicks.toLocaleString('ja-JP')+'件';
      const text=`${data.link?'リンク /'+data.link.slug:'すべてのリンク'}：${range.from}〜${range.through}（JST）の推定転送数 ${amount}。`+
        (s.incomplete||s.uncertain||s.sampled||s.capped?` 観測範囲 ${s.observed}/${data.daily.length}日。未計測は0ではありません。`:'');
      return {content:[{type:'text',text},{type:'text',text:JSON.stringify(data)}],structuredContent:data};
    } catch {return failure();}
  });
}
