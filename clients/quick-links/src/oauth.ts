import { z } from 'zod';
import { isAccessToken } from '@shoug-link/admin-contract/oauth';
import type { Profile } from './profile.js';

const access = z.string().refine(isAccessToken);
const refresh = z.string().regex(/^[!-~]{1,8192}$/);
const token = z.strictObject({
  accessToken: access, expiresAt: z.number().int().positive(), refreshToken: refresh.optional(),
});
const grant = z.object({
  access_token: access, refresh_token: refresh.optional(), token_type: z.string().regex(/^Bearer$/i),
  expires_in: z.number().int().positive().max(86400), resource: z.string().optional(),
});
export type Token = z.output<typeof token>;
export type Code = { code: string; verifier: string };
export type Transport = (request: Request) => Promise<Response>;
export interface TokenStore {
  load(): Promise<unknown>;
  save(value: Token): Promise<void>;
  clear(): Promise<void>;
  exclusive?<T>(operation: () => Promise<T>): Promise<T>;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('authorization-failed');
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}

export async function challenge(verifier: string) {
  check(/^[A-Za-z0-9._~-]{43,128}$/.test(verifier));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export function authorizationUrl(p: Profile, redirect: string, state: string, proof: string) {
  check(p.redirectUri === redirect && /^[A-Za-z0-9._~-]{16,512}$/.test(state) &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{42}$/.test(proof));
  const url = new URL(p.authorizationEndpoint);
  url.search = new URLSearchParams({
    client_id: p.clientId, resource: p.resource, response_type: 'code', redirect_uri: redirect,
    code_challenge: proof, code_challenge_method: 'S256', state,
  }).toString();
  return url.href;
}

export async function browserCode(p: Profile, redirect: string, launch: (url: string) => Promise<string | undefined>) {
  const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
  let verifier, proof;
  do {
    verifier = random();
    proof = await challenge(verifier);
  } while (!/^[A-Za-z0-9]/.test(proof));
  const state = random();
  const callback = await launch(authorizationUrl(p, redirect, state, proof));
  check(callback && callback.length <= 8192 && callback.startsWith(redirect + '?') && !callback.includes('#'));
  const params = new URL(callback).searchParams;
  const code = params.get('code');
  check(!params.has('error') && params.getAll('state').length === 1 && params.get('state') === state &&
    params.getAll('iss').length <= 1 && (!params.has('iss') || params.get('iss') === p.issuer) &&
    params.getAll('code').length === 1 && code && /^[!-~]{1,4096}$/.test(code));
  return {code, verifier};
}

async function readGrant(response: Response) {
  const reader = response.body?.getReader();
  try {
    check(reader && response.status === 200 &&
      response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() === 'application/json');
    const decoder = new TextDecoder('utf-8',{fatal:true});
    let text = '';
    let remaining = 32768;
    for (;;) {
      const part = await reader.read();
      if (part.done) return grant.parse(JSON.parse(text + decoder.decode()));
      remaining -= part.value.length;
      check(remaining >= 0);
      text += decoder.decode(part.value, {stream:true});
    }
  } catch {
    void reader?.cancel().catch(() => {});
    throw new Error('authorization-failed');
  }
}

export function session(p: Profile, store: TokenStore, send: Transport) {
  async function post(url: string, fields: Record<string,string>) {
    return send(new Request(url, {
      method: 'POST', body: new URLSearchParams({...fields, client_id: p.clientId}),
      redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(15000), headers: {Accept: 'application/json'},
    }));
  }

  const exclusive = <T>(operation: () => Promise<T>) => store.exclusive ? store.exclusive(operation) : operation();
  function unchanged(expected: Token | null, actual: Token | null) {
    return expected?.accessToken === actual?.accessToken && expected?.refreshToken === actual?.refreshToken &&
      expected?.expiresAt === actual?.expiresAt;
  }

  async function exchange(fields: Record<string,string>, expected: Token | null) {
    const start = Date.now();
    const value = await readGrant(await post(p.tokenEndpoint, {...fields, resource: p.resource}));
    check(value.resource === undefined || value.resource === p.resource);
    const current = {
      accessToken: value.access_token,
      expiresAt: start + value.expires_in * 1000,
      refreshToken: value.refresh_token ?? fields.refresh_token,
    };
    // A logout via the host settings is outside the command's lock.
    check(unchanged(expected, await load()));
    await store.save(current);
    // Some stores persist the lifetime in whole seconds relative to their own update clock.
    const saved = await load();
    check(saved && saved.accessToken === current.accessToken && saved.refreshToken === current.refreshToken);
    return saved;
  }

  async function load() {
    const raw = await store.load();
    return raw == null ? null : token.parse(raw);
  }

  return {
    async login(authorize: () => Promise<Code>) {
      check(await load() === null);
      const {code,verifier} = await authorize();
      check(/^[!-~]{1,4096}$/.test(code) && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier));
      await exclusive(async () => {
        check(await load() === null);
        await exchange({grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: p.redirectUri}, null);
      });
    },
    async present() { return (await store.load()) != null; },
    async logout() {
      const current = await exclusive(async () => {
        try { return await load(); }
        catch { return undefined; }
        finally { await store.clear(); }
      });
      if (current === null) return true;
      if (!current || !p.revocationEndpoint) return false;
      try {
        for (const [hint,value] of [['refresh_token',current.refreshToken],['access_token',current.accessToken]] as const) {
          if (!value) continue;
          const result = await post(p.revocationEndpoint, {token: value, token_type_hint: hint});
          void result.body?.cancel().catch(() => {});
          check(result.status === 200);
        }
        return true;
      } catch { return false; }
    },
    credentials() {
      let renewed = false;
      let used: Token | null = null;
      function renew() {
        return exclusive(async () => {
          const current = await load();
          check(current?.refreshToken && !renewed && unchanged(used,current));
          renewed = true;
          return exchange({grant_type: 'refresh_token', refresh_token: current.refreshToken}, current);
        });
      }
      return {
        async accessToken() {
          const current = await load();
          check(current && (!used || unchanged(used,current)));
          used = current;
          if (current.expiresAt <= Date.now() + 5000) used = await renew();
          return used.accessToken;
        },
        async refresh() { used = await renew(); },
      };
    },
  };
}
