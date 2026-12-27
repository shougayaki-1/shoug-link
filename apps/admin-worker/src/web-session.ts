// Document and subresource requests cannot send the custom API header.
// Both must present exactly the verified application cookie, never Bearer or service credentials.
export function matchingWebCookie(request: Request): string | null {
  const h = request.headers;
  if (h.has('authorization') || h.has('cf-access-client-id') || h.has('cf-access-client-secret')) return null;
  const assertion = h.get('cf-access-jwt-assertion');
  const cookies = (h.get('cookie') ?? '').split(';').map(value => value.trim())
    .filter(value => /^CF_Authorization\s*=/.test(value));
  return assertion && cookies.length === 1 && cookies[0] === 'CF_Authorization='+assertion ? assertion : null;
}

export function webAssertion(request: Request, origin: string): string | null {
  const h = request.headers;
  if (h.get('sec-fetch-site') !== 'same-origin' || h.get('x-shoug-web') !== '1' ||
      ((request.method !== 'GET' || h.has('origin')) && h.get('origin') !== origin)) return null;
  return matchingWebCookie(request);
}

const encoder = new TextEncoder();
async function signingKey(secret: string) {
  return crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
function message(assertion: string, until: number) {
  return encoder.encode(JSON.stringify(['web-links-v1',assertion,until]));
}
export async function issueToken(secret: string, assertion: string, expires: number) {
  const until = Math.min(Math.floor(Date.now()/1000)+300,expires);
  const signature = await crypto.subtle.sign('HMAC',await signingKey(secret),message(assertion,until));
  return until+'.'+Array.from(new Uint8Array(signature),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function validToken(secret: string, assertion: string, token: string | null) {
  const match = /^(\d{10})\.([a-f0-9]{64})$/.exec(token ?? '');
  if (!match?.[2] || Number(match[1]) <= Date.now()/1000) return false;
  const signature = Uint8Array.from(match[2].match(/../g)!,byte=>parseInt(byte,16));
  return crypto.subtle.verify('HMAC',await signingKey(secret),signature,message(assertion,Number(match[1])));
}
