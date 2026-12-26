// Managed OAuth tokens are opaque. Cloudflare can prefix them with "oauth:".
// This checks HTTP transport syntax only; Access and the signed app assertion
// still authenticate the request independently.
export function isAccessToken(input:unknown):input is string {
  return typeof input==='string' && input.length<=8192 && /^(?:oauth:)?[A-Za-z0-9._~+/-]+=*$/.test(input);
}

export function isBearerAuthorization(value:string|null) {
  return value!==null && /^Bearer /i.test(value) && isAccessToken(value.slice(7));
}
