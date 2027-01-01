// Reproduce the actual OAuth Provider and named Worker RPC acceptance in CI.
// Only newly generated, in-memory synthetic DB/KV and loopback networking.
import {mkdtemp,cp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {writeEmbeddedWeb} from '../../admin-worker/scripts/embed-web.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const entry=createRequire(import.meta.url).resolve('miniflare');
const proof=await mkdtemp(join(tmpdir(),'shoug-link-provider-ci-'));
const bundle=(input,output)=>build({entryPoints:[join(root,input)],outfile:join(proof,output),
  bundle:true,minify:true,format:'esm',platform:'browser',target:'es2022',conditions:['workerd','worker','browser'],
  external:['cloudflare:workers']});
try {
  await cp(join(root,'packages/core-db/migrations'),join(proof,'migrations'),{recursive:true});
  await cp(join(root,'packages/analytics-db/migrations'),join(proof,'analytics-migrations'),{recursive:true});
  // Use a separate enabled Web build for the approval route. Existing CI's
  // default, disabled Web dist remains unchanged for its browser tests.
  const web=join(proof,'web');
  execFileSync('pnpm',['--filter','@shoug-link/admin-web','exec','vite','build','--outDir',web,'--emptyOutDir'],{
    cwd:root,stdio:'inherit',env:{...process.env,VITE_WEB_API_ENABLED:'true',VITE_ANALYTICS_ENABLED:'true',VITE_MCP_APPROVALS_ENABLED:'true'}});
  writeEmbeddedWeb(web);
  await Promise.all([
    bundle('apps/mcp-worker/dist/oauth-worker.js','mcp.js'),
    bundle('apps/admin-worker/dist/direct-entry.js','direct.js'),
    bundle('apps/redirect-worker/dist/index.js','redirect.js'),
  ]);
  for(const connector of [[],['--chatgpt-stage'],['--chatgpt-prod']])execFileSync(process.execPath,['apps/mcp-worker/test/provider-rpc.mjs',entry,proof,'--with-web',...connector],
    {cwd:root,stdio:'inherit',timeout:120_000});
} finally {await rm(proof,{recursive:true,force:true});}
