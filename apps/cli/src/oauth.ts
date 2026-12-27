import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { z } from 'zod';
import { isAccessToken } from '@shoug-link/admin-contract/oauth';
import { createAdminClient } from '@shoug-link/admin-sdk';
import { CliError } from './errors.js';

// Deployment-owned public client metadata. No client secret, production origin,
// metadata URL supplied by a destination, or arbitrary token server.
const origin = 'https://link-dev.shoug.org';
const endpoint = z.string().max(1024).regex(/^https:\/\/[a-z0-9.-]+\/[a-zA-Z0-9/_-]+$/);
const config = z.strictObject({
  issuer: z.string().regex(/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/),
  resource: z.enum([origin, origin + '/api/v1']),
  clientId: z.string().regex(/^[A-Za-z0-9._~-]{1,512}$/),
  authorizationEndpoint: endpoint,
  tokenEndpoint: endpoint,
  revocationEndpoint: endpoint.optional(),
  loopbackPort: z.number().int().min(1024).max(65535).optional(),
}).refine(p => {
  const urls = [p.authorizationEndpoint, p.tokenEndpoint];
  if (p.revocationEndpoint) urls.push(p.revocationEndpoint);
  return new Set(urls).size === urls.length && urls.every(url => new URL(url).origin === p.issuer);
});

export type Profile = z.output<typeof config>;
export function profile(input: unknown) {
  const parsed = config.safeParse(input);
  if (!parsed.success) throw new CliError('profile');
  return parsed.data;
}

const bearer = z.string().refine(isAccessToken);
const refresh = z.string().regex(/^[!-~]{1,8192}$/);
const grant = z.object({
  token_type: z.string().regex(/^Bearer$/i),
  access_token: bearer,
  expires_in: z.number().int().positive().max(86400),
  refresh_token: refresh.optional(),
  resource: z.string().optional(),
});
const credentials = z.strictObject({
  access: bearer, expires: z.number().int().positive(), refresh: refresh.optional(),
});

interface Store {
  getPassword(): Promise<string | null>;
  setPassword(value: string): Promise<void>;
  deleteCredential(): Promise<boolean>;
}
export type OpenBrowser = (url: string) => Promise<void>;
type Transport = (request: Request) => Promise<Response>;

async function authorize(p: Profile, open: OpenBrowser) {
  // Access documents a leading '-' or '_' incompatibility. Regenerate the
  // pair, never edit a challenge or fall back to plain PKCE.
  let verifier: string;
  let challenge: string;
  do {
    verifier = randomBytes(32).toString('base64url');
    challenge = createHash('sha256').update(verifier).digest('base64url');
  } while (!/^[A-Za-z0-9]/.test(challenge));
  const state = randomBytes(32).toString('base64url');
  const server = createServer({ maxHeaderSize: 16384, headersTimeout: 10_000, requestTimeout: 15_000 });
  server.listen(p.loopbackPort ?? 0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new CliError('callback');
    const host = '127.0.0.1:' + address.port;
    const redirect = 'http://' + host + '/oauth/callback';
    const url = new URL(p.authorizationEndpoint);
    url.search = new URLSearchParams({
      response_type: 'code', client_id: p.clientId, redirect_uri: redirect, resource: p.resource,
      state, code_challenge: challenge, code_challenge_method: 'S256',
    }).toString();
    const code = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new CliError('callback')), 120_000);
      server.once('close', () => clearTimeout(timer));
      server.once('error', reject);
      let consumed = false;
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
        const target = req.url ?? '';
        if (consumed || req.method !== 'GET' || req.headers.host !== host || req.headersDistinct.host?.length !== 1 ||
            !target.startsWith('/oauth/callback?') || target.includes('#') || target.length > 8192) {
          res.writeHead(400).end('Request rejected.');
          return;
        }
        const params = new URLSearchParams(target.slice(target.indexOf('?') + 1));
        if (params.getAll('state').length !== 1 || params.get('state') !== state ||
            params.getAll('iss').length > 1 || (params.has('iss') && params.get('iss') !== p.issuer)) {
          res.writeHead(400).end('Request rejected.');
          return;
        }
        consumed = true;
        const value = params.get('code');
        if (params.has('error') || params.getAll('code').length !== 1 || !value || !/^[!-~]{1,4096}$/.test(value)) {
          res.writeHead(400).end('Authorization failed.', () => reject(new CliError('callback')));
          return;
        }
        res.end('Return to the terminal. You can close this window.', () => resolve(value));
      });
      void open(url.href).catch(() => reject(new CliError('callback')));
    });
    return { code, redirect_uri: redirect, code_verifier: verifier };
  } catch {
    throw new CliError('callback');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function post(send: Transport, url: string, fields: Record<string, string>) {
  try {
    return await send(new Request(url, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'error', credentials: 'omit',
      cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'application/json' },
    }));
  } catch {
    throw new CliError('oauth');
  }
}

async function readGrant(response: Response) {
  const body = response.body?.getReader();
  if (!body || response.status !== 200 ||
      response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    void body?.cancel().catch(() => {});
    throw new CliError('oauth');
  }
  const chunks: Uint8Array[] = [];
  let remaining = 32768;
  try {
    for (;;) {
      const { value, done } = await body.read();
      if (done) break;
      remaining -= value.byteLength;
      if (remaining < 0) throw new CliError('oauth');
      chunks.push(value);
    }
    return grant.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    void body.cancel().catch(() => {});
    throw new CliError('oauth');
  }
}

export function createSession(p: Profile, store: Store, open: OpenBrowser, send: Transport = fetch) {
  async function read() {
    try { return await store.getPassword(); }
    catch { throw new CliError('store'); }
  }
  function decode(value: string) {
    try { return credentials.parse(JSON.parse(value)); }
    catch { throw new CliError('corrupt'); }
  }
  async function exchange(fields: Record<string, string>) {
    const now = Date.now();
    const response = await post(send, p.tokenEndpoint, { ...fields, client_id: p.clientId, resource: p.resource });
    const token = await readGrant(response);
    if (token.resource !== undefined && token.resource !== p.resource) throw new CliError('oauth');
    const stored = {
      access: token.access_token, expires: now + token.expires_in * 1000,
      refresh: token.refresh_token ?? fields.refresh_token,
    };
    try { await store.setPassword(JSON.stringify(stored)); }
    catch { throw new CliError('store'); }
    return stored;
  }
  return {
    async login() {
      if (await read() !== null) throw new CliError('session');
      const fields = await authorize(p, open);
      await exchange({ grant_type: 'authorization_code', ...fields });
    },
    async logout() {
      const raw = await read();
      if (raw === null) return;
      try {
        // A user-requested logout must also clear unreadable older formats.
        // Do not remove an entry if the OS could not read it in the first place.
        const current = decode(raw);
        if (!p.revocationEndpoint) throw new CliError('revoke');
        // Failure to revoke a refresh token may leave the access token usable.
        let failed = false;
        for (const [hint, token] of [['refresh_token', current.refresh], ['access_token', current.access]] as const) {
          if (!token) continue;
          try {
            const response = await post(send, p.revocationEndpoint, { client_id: p.clientId, token, token_type_hint: hint });
            void response.body?.cancel().catch(() => {});
            if (response.status !== 200) failed = true;
          } catch {
            failed = true;
          }
        }
        if (failed) throw new CliError('revoke');
      } catch {
        throw new CliError('revoke');
      } finally {
        try { await store.deleteCredential(); } catch { throw new CliError('store'); }
      }
    },
    async api() {
      const raw = await read();
      if (raw === null) throw new CliError('login');
      let current = decode(raw);
      let renewed = false;
      async function renew() {
        if (!current.refresh || renewed) throw new CliError('login');
        renewed = true;
        current = await exchange({ grant_type: 'refresh_token', refresh_token: current.refresh });
      }
      return createAdminClient({
        origin,
        async accessToken() {
          if (current.expires <= Date.now() + 5000) await renew();
          return current.access;
        },
        refresh: renew,
        transport: req => send(new Request(req, { signal: AbortSignal.timeout(15_000) })),
      });
    },
  };
}
