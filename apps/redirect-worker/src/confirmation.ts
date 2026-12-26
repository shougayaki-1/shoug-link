const lifetime = 300;
// Before NFC, 512 UTF-16 units can each require three UTF-8 bytes, each
// percent-encoded as three ASCII bytes. Also allow for the grant and consent.
const maxPasswordFormBytes = 512 * 3 * 3 + 192;
const cookieName = '__Host-sl-confirm';
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const bytes = (value: string) => Uint8Array.from(value.match(/../g)!, pair => Number.parseInt(pair, 16));
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));

interface Confirmation {
  host: string;
  slug: string;
  urlId: string;
  linkId: string;
  revision: number;
  used: number;
  max: number;
  password?: { credentialRevision: number; confirm: boolean };
}

export async function confirmationKey(secret?: string) {
  if (!secret || !/^[0-9a-f]{64}$/.test(secret)) return null;
  return crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function session(request: Request) {
  const values = (request.headers.get('cookie') ?? '').split(';').map(pair => pair.trim())
    .filter(pair => pair.startsWith(cookieName + '='));
  const value = values[0]?.slice(cookieName.length + 1);
  return values.length === 1 && value && /^[0-9a-f]{64}$/.test(value) ? value : null;
}

function payload(target: Confirmation, cookie: string, expiry: number, nonce: string) {
  return encoder.encode(JSON.stringify([
    target.password ? 'unlock-v1' : 'continue-v1', target.host, target.slug, target.urlId, target.linkId, target.revision,
    target.used, target.max, cookie, expiry, nonce,
    ...(target.password ? [target.password.credentialRevision, target.password.confirm] : []),
  ]));
}

export async function confirmationForm(request: Request, target: Confirmation, key: CryptoKey, headers: Headers) {
  const cookie = session(request) ?? random();
  const expiry = Math.floor(Date.now() / 1000) + lifetime;
  const nonce = random();
  const signature = await crypto.subtle.sign('HMAC', key, payload(target, cookie, expiry, nonce));
  const token = expiry + '.' + nonce + '.' + hex(new Uint8Array(signature));
  const styleNonce = random();
  headers.set('Set-Cookie', cookieName + '=' + cookie + '; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + lifetime);
  headers.set('Content-Security-Policy',
    `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'nonce-${styleNonce}'`);
  // no-referrer would turn a same-origin form POST's Origin into "null".
  // Send only the origin here. The subsequent 303 restores no-referrer.
  headers.set('Referrer-Policy', 'strict-origin');
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('X-Robots-Tag', 'noindex, nofollow, nosnippet');
  // No third-party resources, client-side code, destination or account metadata.
  // Only canonical, single-segment slugs are allowed inside the form action.
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(target.slug)) throw new Error('Invalid slug');
  const once = target.max === 1;
  const title = target.password ? 'パスワードが必要です' : once ? '一度だけ開けるリンクです' : '利用回数に制限があります';
  const notice = target.max > 0 ? `<p>${once ? '一度だけ開けるリンクです。' : ''}続けると1回分を使用します。転送先を読み込めなかった場合も、使用した回数は戻りません。</p>
<p lang="en">${once ? 'This link can be opened only once. ' : ''}Continuing uses one visit, even if the destination fails to load.</p>` : '';
  const fields = target.password ? `<label>パスワード / <span lang="en">Password</span>
<input type="password" name="password" required maxlength="512" autocomplete="off" spellcheck="false" autocapitalize="none"></label>
${target.password.confirm ? '<label class="consent"><input name="confirm" type="checkbox" value="yes" required>1回分を使用します / <span lang="en">Use one visit</span></label>' : ''}` : '';
  return new Response(`<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>リンクを開く前に</title>
<style nonce="${styleNonce}">
body{margin:0;background:#f6f7fc;color:#1a1b24;font:1rem/1.65 system-ui,sans-serif}
main{max-width:28rem;margin:12vh auto;padding:1.5rem}h1{font-size:1.5rem;line-height:1.4}
input[type=password]{box-sizing:border-box;display:block;width:100%;font:inherit;padding:.7rem;border-radius:.6rem;border:1px solid;margin:.4rem 0 1rem}
.consent{display:block;min-height:48px;margin-bottom:1rem}.consent input{width:1.2rem;height:1.2rem;vertical-align:middle}
button{font:inherit;font-weight:600;color:white;background:#3859c8;border:0;border-radius:2rem;padding:.85rem 1rem;width:100%;cursor:pointer}
button:focus-visible{outline:3px solid currentColor;outline-offset:-5px}
@media(prefers-color-scheme:dark){body{background:#12131a;color:#e5e4ed}button{color:#182962;background:#b8c6ff}}
</style></head><body><main><h1>${title}</h1>
${notice}
<form method="post" action="/_/${target.password ? 'unlock' : 'continue'}/${target.slug}">
<input type="hidden" name="grant" value="${token}">
${fields}
<button type="submit">リンクを開く / <span lang="en">Continue</span></button></form></main></body></html>`, { headers });
}

// Accept only the generated encoding, with no duplicate or extra fields.
// Bound the streamed bytes even when the sender omitted Content-Length.
async function readForm(request: Request, maxBytes: number) {
  const type = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded' || request.headers.has('Content-Encoding')) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const buffer = new Uint8Array(maxBytes);
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (length + part.value.byteLength > buffer.length) {
        void reader.cancel().catch(() => {});
        return null;
      }
      buffer.set(part.value, length);
      length += part.value.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, length));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function verifyConfirmation(request: Request, target: Confirmation, key: CryptoKey) {
  const cookie = session(request);
  if (
    !cookie || request.method !== 'POST' || request.headers.get('Origin') !== 'https://' + target.host ||
    request.headers.get('Sec-Fetch-Site') !== 'same-origin' || new URL(request.url).search
  ) return null;
  const body = await readForm(request, target.password ? maxPasswordFormBytes : 192);
  if (!body) return null;
  const parts = /^grant=([0-9]{10})\.([0-9a-f]{64})\.([0-9a-f]{64})(?:&password=([^&]*))?(&confirm=yes)?$/.exec(body);
  if (!parts || !!target.password !== (parts[4] !== undefined) || !!target.password?.confirm !== !!parts[5]) return null;
  const expiry = Number(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (expiry <= now || expiry > now + lifetime) return null;
  const valid = await crypto.subtle.verify('HMAC', key, bytes(parts[3]!), payload(target, cookie, expiry, parts[2]!));
  if (!valid) return null;
  try {
    // A malformed percent escape must not be coerced into a different password.
    const password = parts[4] === undefined ? undefined : decodeURIComponent(parts[4].replace(/\+/g, ' '));
    return { expiresAt: expiry * 1000, nonce: parts[2]!, password };
  } catch {
    return null;
  }
}
