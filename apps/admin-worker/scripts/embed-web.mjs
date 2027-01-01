import { lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

// From a clean checkout after building admin-worker and admin-web:
//   node apps/admin-worker/scripts/embed-web.mjs
// Reads the existing Web build verbatim, including its VITE_WEB_API_ENABLED choice.
// The optional dist/direct-entry.js runs the API and Web shell as a single Worker
// and retains the private named RPC entry. Neither RPC bindings nor HTTP routes
// are created here. The normal dist/index.js is still API-only.
// Regenerate after each Web build. No deployment or Worker variables are changed.
//
// A local review budget for the generated module, excluding Worker code and dependencies.
const budget = 2 * 1024 * 1024;
const types = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['app.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['link.svg', 'image/svg+xml'],
  ['link-180.png', 'image/png'],
  ['link-192.png', 'image/png'],
  ['link-512.png', 'image/png'],
  ['uqr-LICENSE.txt', 'text/plain; charset=utf-8'],
  ['jsqr-LICENSE.txt', 'text/plain; charset=utf-8'],
]);

export function readWebAssets(root) {
  if (!lstatSync(root).isDirectory() || !lstatSync(join(root, 'assets')).isDirectory()) {
    throw new Error('Expected regular Web build directories');
  }
  const names = readdirSync(root);
  const chunks = readdirSync(join(root, 'assets')).sort();
  const modules = new Map(chunks.map(name =>
    [/^(index|jsQR|AnalyticsPage|HealthPage|WebhooksPage|ApprovalPage)-[\w-]+\.js$/.exec(name)?.[1], name]));
  const entry = modules.get('index');
  if (names.length !== types.size + 1 || names.some(name => name !== 'assets' && !types.has(name)) ||
      modules.has(undefined) || modules.size !== chunks.length || !entry || !modules.has('jsQR')) {
    throw new Error('Unexpected Web output. Review the assets before embedding.');
  }
  const scripts = chunks.map(name => ['assets/' + name, 'text/javascript; charset=utf-8']);
  const entries = new Map();
  let size = 0;
  for (const [name, contentType] of [...types, ...scripts]) {
    const path = join(root, name);
    const stat = lstatSync(path);
    size += stat.size;
    if (!stat.isFile() || !stat.size || size > budget) throw new Error('Invalid or oversized Web asset');
    const bytes = readFileSync(path);
    const body = contentType === 'image/png'
      ? {base64:bytes.toString('base64')}
      : {text:new TextDecoder('utf-8', {fatal:true}).decode(bytes)};
    entries.set('/'+name, {contentType, ...body});
  }
  // Vite uses quoted strings or plain template literals for these imports.
  const main = entries.get('/assets/' + entry).text;
  const imports = new Set(Array.from(main.matchAll(/\bimport\((["'\x60])\.\/([\w-]+\.js)\1\)/g), match => match[2]));
  if (!entries.get('/index.html').text.includes('src="/assets/' + entry + '"') ||
      imports.size !== chunks.length - 1 || chunks.some(name => name !== entry && !imports.has(name))) {
    throw new Error('Web entry and compiled script do not match');
  }
  return entries;
}

export function writeEmbeddedWeb(webRoot=fileURLToPath(new URL('../../admin-web/dist/', import.meta.url))) {
  const output = new URL('../dist/direct-entry.js', import.meta.url);
  // A failed refresh must not leave an older entry deployable under this name.
  rmSync(output, {force:true});
  const assets = readWebAssets(webRoot);
  const source = "import { createDirectWorker } from './direct-assets.js';\n" +
    "export { McpAdmin, NativeAdmin } from './worker.js';\n" +
    'export default createDirectWorker(new Map(' + JSON.stringify([...assets]) + '));\n';
  const bytes = Buffer.byteLength(source);
  if (bytes > budget) throw new Error('Generated Web module exceeds the local review budget');
  writeFileSync(output, source, {flag:'wx'});
  console.log(JSON.stringify({files:assets.size, bytes, gzipBytes:gzipSync(source).length}));
}
if (import.meta.main) writeEmbeddedWeb();
