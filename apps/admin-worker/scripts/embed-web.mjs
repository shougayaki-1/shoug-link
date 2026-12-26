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
  const chunks = readdirSync(join(root, 'assets'));
  const entry = chunks.find(name => /^index-[a-zA-Z0-9_-]+\.js$/.test(name));
  const decoder = chunks.find(name => /^jsQR-[a-zA-Z0-9_-]+\.js$/.test(name));
  if (names.length !== types.size + 1 || names.some(name => name !== 'assets' && !types.has(name)) ||
      chunks.length !== 2 || !entry || !decoder) {
    throw new Error('Unexpected Web output. Review the assets before embedding.');
  }
  const scripts = [entry, decoder].map(name => ['assets/' + name, 'text/javascript; charset=utf-8']);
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
  if (!entries.get('/index.html').text.includes('src="/assets/' + entry + '"') ||
      !entries.get('/assets/' + entry).text.includes('./' + decoder)) {
    throw new Error('Web entry and compiled script do not match');
  }
  return entries;
}

if (import.meta.main) {
  const output = new URL('../dist/direct-entry.js', import.meta.url);
  // A failed refresh must not leave an older entry deployable under this name.
  rmSync(output, {force:true});
  const assets = readWebAssets(fileURLToPath(new URL('../../admin-web/dist/', import.meta.url)));
  const source = "import { createDirectWorker } from './direct-assets.js';\n" +
    "export { McpAdmin } from './worker.js';\n" +
    'export default createDirectWorker(new Map(' + JSON.stringify([...assets]) + '));\n';
  const bytes = Buffer.byteLength(source);
  if (bytes > budget) throw new Error('Generated Web module exceeds the local review budget');
  writeFileSync(output, source, {flag:'wx'});
  console.log(JSON.stringify({files:assets.size, bytes, gzipBytes:gzipSync(source).length}));
}
