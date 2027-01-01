import {validAccessConfig,type AccessConfig} from './index.js';

export interface McpSettings {
  MCP_ENABLED?:string;
  MCP_AUTH_MODE?:string;
  ADMIN_API_ENABLED?:string;
  NATIVE_ENABLED?:string;
  NATIVE_CREATE_ENABLED?:string;
  MCP_ORIGIN?:string;
  MCP_ACCESS_AUDIENCE?:string;
  MCP_CREATE_ENABLED?:string;
  MCP_RULES_ENABLED?:string;
  MCP_APPROVALS_ENABLED?:string;
  MCP_METADATA_ENABLED?:string;
  MCP_CHATGPT_MANAGEMENT_ENABLED?:string;
  MCP_ANALYTICS_ENABLED?:string;
  WEB_ACCESS_AUDIENCE?:string;
  ACCESS_AUDIENCE?:string;
  ACCESS_ISSUER?:string;
  ACCESS_OWNER_SUBJECT?:string;
  ADMIN_ORIGIN?:string;
}

// Both Workers derive this independently from their own bindings. Neither
// accepts an audience, identity, URL, scope or issuer supplied in tool input.
export function mcpAccess(env:McpSettings):AccessConfig|null {
  const {MCP_ORIGIN:origin,ADMIN_ORIGIN:admin,ACCESS_ISSUER:issuer,
    MCP_ACCESS_AUDIENCE:audience,ACCESS_OWNER_SUBJECT:ownerSubject}=env;
  // The dedicated Provider Worker does not need a placeholder application
  // audience for an explicitly disabled legacy external API. The Admin
  // Worker retains its existing API audience, if configured, and all present
  // audiences must still be valid and distinct. Legacy/unknown modes retain
  // the original three-audience requirement.
  const apiOptional=env.MCP_AUTH_MODE==='oauth-provider' && env.ADMIN_API_ENABLED==='false';
  const audiences=[env.ACCESS_AUDIENCE,env.WEB_ACCESS_AUDIENCE,audience]
    .filter(value=>value!==undefined);
  if (env.MCP_ENABLED!=='true' || !origin || !admin || !issuer || !audience || !ownerSubject ||
      (!apiOptional&&!env.ACCESS_AUDIENCE) || !env.WEB_ACCESS_AUDIENCE || admin===origin ||
      new Set(audiences).size!==audiences.length) return null;
  const config={issuer,audience,origin,ownerSubject};
  if (!validAccessConfig(config) ||
      (env.ACCESS_AUDIENCE!==undefined && !validAccessConfig({...config,origin:admin,audience:env.ACCESS_AUDIENCE})) ||
      !validAccessConfig({...config,origin:admin,audience:env.WEB_ACCESS_AUDIENCE})) return null;
  for (const site of [origin,admin]) {
    const host=new URL(site).hostname;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host) ||
        host.length>253 || host==='workers.dev' || host.endsWith('.pages.dev')) return null;
  }
  return config;
}

// Separate resource preserves the existing analytics-only ChatGPT connection.
// Both Workers independently derive the exact allowed resource from bindings.
export function mcpManagementResource(env:McpSettings):string|null {
  if(env.MCP_CHATGPT_MANAGEMENT_ENABLED!=='true'||env.MCP_AUTH_MODE!=='oauth-provider')return null;
  const config=mcpAccess(env);
  return config&&['https://mcp-dev.link.shoug.org','https://mcp.link.shoug.org'].includes(config.origin)
    ? config.origin+'/mcp/manage':null;
}
