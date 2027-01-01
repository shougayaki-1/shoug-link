import { WorkerEntrypoint } from 'cloudflare:workers';
import { checkMcpConsent,invokeMcp,type McpAdminEnv } from './mcp.js';

// The public fetch handler exposes no RPC route. A private Service Binding
// must explicitly select this named entrypoint. Legacy access requires its signed
// dedicated assertion; provider mode independently validates the OAuth grant.
export { default } from './index.js';
export class McpAdmin extends WorkerEntrypoint<McpAdminEnv> {
  async checkConsent(input:unknown) {
    return checkMcpConsent(this.env,input);
  }
  async invoke(input:unknown) {
    return invokeMcp(this.env,input);
  }
}
