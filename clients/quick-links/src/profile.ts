import { z } from 'zod';

export const origin = 'https://link-dev.shoug.org';
export const raycastRedirect = 'com.raycast:/oauth?package_name=Extension';
const endpoint = z.string().max(1024).regex(/^https:\/\/[a-z0-9.-]+\/[a-zA-Z0-9/_-]+$/);
const metadata = z.strictObject({
  issuer: z.string().regex(/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/),
  resource: z.enum([origin, origin + '/api/v1']),
  clientId: z.string().regex(/^[A-Za-z0-9._~-]{1,512}$/),
  redirectUri: z.string(),
  authorizationEndpoint: endpoint,
  tokenEndpoint: endpoint,
  revocationEndpoint: endpoint.optional(),
}).refine(p => {
  const urls = [p.authorizationEndpoint, p.tokenEndpoint];
  if (p.revocationEndpoint) urls.push(p.revocationEndpoint);
  return new Set(urls).size === urls.length && urls.every(url => new URL(url).origin === p.issuer);
});
export type Profile = z.output<typeof metadata>;

// Build input is deployment-owned public metadata. Reject unknown fields, including secrets.
export function profile(client: 'browser' | 'raycast', json?: string): Profile | null {
  if (!json) return null;
  try {
    const p = metadata.parse(JSON.parse(json));
    if (client === 'browser' ? /^https:\/\/[a-p]{32}\.chromiumapp\.org\/oauth$/.test(p.redirectUri)
      : p.redirectUri === raycastRedirect) return p;
  } catch { /* Never echo metadata on a failed build. */ }
  throw new Error('Invalid public OAuth metadata');
}
