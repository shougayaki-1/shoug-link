// Run only inside a network-isolated scratch directory with a verified,
// already installed Miniflare. The probe never imports an actual credential.
// For process-level CPU comparisons run once with --baseline and once without.
import { pathToFileURL } from 'node:url';
const entry = process.argv[2];
if (!entry?.startsWith('/')) throw new Error('Pass the installed Miniflare entry');
const baseline = process.argv[3] === '--baseline';
const samples = 12;
const { Miniflare } = await import(pathToFileURL(entry));
const mf = new Miniflare({
  modules: true, host: '127.0.0.1', port: 0, cf: false, compatibilityDate: '2026-02-05',
  script: `export default {
    async fetch() {
      const message = crypto.getRandomValues(new Uint8Array(32));
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await crypto.subtle.importKey('raw', message, 'PBKDF2', false, ['deriveBits']);
      if (${baseline}) return Response.json({ baseline: true });
      const bits = await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations:600000}, key, 256);
      return Response.json({ supported: bits.byteLength === 32 });
    }
  }`,
});
try {
  for (let i = 0; i < samples; i++) {
    const response = await mf.dispatchFetch('https://synthetic.test/', { redirect: 'manual' });
    if (response.status !== 200) throw Error('Local probe failed');
    const result = await response.json();
    if (baseline ? !result.baseline : !result.supported) throw Error('Unexpected local result');
  }
  console.log(JSON.stringify({ runtime: 'local workerd', algorithm: 'PBKDF2-HMAC-SHA256', samples, baseline,
    iterations: baseline ? null : 600000 }));
} finally {
  await mf.dispose();
}
