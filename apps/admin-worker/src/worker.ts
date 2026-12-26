import { WorkerEntrypoint } from 'cloudflare:workers';
import { invokeMcp,type McpAdminEnv } from './mcp.js';

// The public fetch handler exposes no RPC route. A private Service Binding
// must explicitly select this named entrypoint and still present a signed
// assertion for the dedicated audience.
export { default } from './index.js';
export class McpAdmin extends WorkerEntrypoint<McpAdminEnv> {
  async invoke(input:unknown) {
    return invokeMcp(this.env,input);
  }
}
