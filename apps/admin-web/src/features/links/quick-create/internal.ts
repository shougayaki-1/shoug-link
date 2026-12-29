import { link } from '@shoug-link/admin-contract/links';
import { createdReceipt, type CreateLink } from './model.ts';

const options = {
  credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
  referrerPolicy: 'no-referrer',
} as const;

const json = (response: Response) =>
  response.headers.get('content-type')?.split(';')[0]?.trim() === 'application/json';

export async function rulesRestricted(response: Response) {
  if (response.status !== 409 || response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/problem+json') return false;
  const problem = await response.json().catch(() => null);
  return problem?.code === 'rules_restricted';
}

export async function webMutation(path: string, method: 'PATCH'|'DELETE'|'POST'|'PUT', key: string,
                                  body?: object, etag?: string) {
  const health=method==='POST' && /^\/internal\/api\/links\/[a-f0-9-]{36}\/health\/check$/.test(path);
  const catalogEdit=(method==='PATCH'||method==='DELETE') && /^\/internal\/api\/(?:folders|tags)\/[a-f0-9-]{36}$/.test(path);
  const aliasRoute=method==='POST' ? /^\/internal\/api\/links\/[a-f0-9-]{36}\/aliases$/.test(path)
    : (method==='PATCH'||method==='DELETE') && /^\/internal\/api\/links\/[a-f0-9-]{36}\/aliases\/[a-f0-9-]{36}$/.test(path);
  const usageRoute = (method==='PUT' || method==='DELETE') && /^\/internal\/api\/links\/[a-f0-9-]{36}\/(?:usage-limit|password)$/.test(path) ||
    method==='POST' && /^\/internal\/api\/links\/[a-f0-9-]{36}\/usage-limit\/reset$/.test(path);
  const webhook=method==='POST'
    ? /^\/internal\/api\/(?:webhooks(?:\/[a-f0-9-]{36}\/(?:test|rotate-secret))?|webhook-deliveries\/[a-f0-9-]{36}\/retry)$/.test(path)
    : (method==='PATCH'||method==='DELETE') && /^\/internal\/api\/webhooks\/[a-f0-9-]{36}$/.test(path);
  const rules=(method==='PUT' && /^\/internal\/api\/links\/[a-f0-9-]{36}\/rules$/.test(path)) ||
    (method==='POST' && /^\/internal\/api\/links\/[a-f0-9-]{36}\/rules\/evaluate$/.test(path));
  const catalog=method==='POST' && ['/internal/api/folders','/internal/api/tags'].includes(path);
  const links=method!=='PUT' && /^\/internal\/api\/links(?:\/[a-f0-9-]{36}(?:\/duplicate|(?:\/versions\/[1-9][0-9]*)?\/restore)?)?$/.test(path);
  if (!webhook && !health && !catalogEdit && !aliasRoute && !usageRoute && !rules && !catalog && !links) throw Error('Invalid route');
  const signal = AbortSignal.timeout(15000);
  const headers = {'X-Shoug-Web':'1'};
  const csrf = await fetch('/internal/api/csrf',{...options,headers,signal});
  if (csrf.status !== 200 || !json(csrf)) return {sent:false,response:csrf};
  const {token} = await csrf.json();
  if (typeof token !== 'string' || !/^\d{10}\.[0-9a-f]{64}$/.test(token)) throw Error('Invalid CSRF response');
  const response = await fetch(path,{
    // WebKit serializes Origin as null for unsafe same-origin requests under
    // no-referrer. Keep the exact server Origin check, and send only the origin
    // rather than the document path or query. The CSRF GET remains no-referrer.
    ...options, referrerPolicy:'strict-origin', signal, method,
    headers:{...headers,'X-CSRF-Token':token,'Idempotency-Key':key,
      ...(body && {'Content-Type':'application/json'}), ...(etag && {'If-Match':etag})},
    body:JSON.stringify(body),
  });
  return {sent:true,response};
}

export const internalCreate: CreateLink = async ({destinationUrl,idempotencyKey,oneUse,password,title,slug}) => {
  const {sent,response} = await webMutation('/internal/api/links','POST',idempotencyKey,
    {destinationUrl,password,title,slug,...(oneUse && {usageLimit:{maxCount:1,requiresConfirmation:true}})});
  if (!sent) return response.status === 401 || response.status === 403
    ? {kind:'rejected',reason:'auth'} : {kind:'unknown'};
  if (response.status === 201 && json(response)) {
    const body = await response.json().catch(() => null);
    const parsed = link.safeParse(body);
    if (!parsed.success) return { kind: 'unknown' };
    const item = parsed.data;
    const location = response.headers.get('location');
    if (location !== null && location !== '/internal/api/links/' + item.id) return { kind: 'unknown' };
    const receipt = createdReceipt({ ...item, etag: response.headers.get('etag') ?? '' }, slug);
    const expectedLimit = oneUse ? item.usageLimit?.maxCount === 1 && item.usageLimit.requiresConfirmation
      : item.usageLimit === undefined;
    if (receipt && body.shortUrl === receipt.shortUrl && body.destinationUrl === new URL(destinationUrl).href &&
        expectedLimit && item.passwordProtected === (password === undefined ? undefined : true) &&
        !item.folderId && !item.tagIds?.length && item.status === 'active') return { kind: 'created', ...receipt };
  }
  // Access may expire after commit. Preserve the original key for ambiguous retries.
  if (response.status === 422) return {kind:'rejected',reason:'invalid'};
  if (response.status === 409) {
    const problem = await response.json().catch(() => null);
    return {kind:'rejected',reason:problem?.code === 'slug_taken' ? 'slug' : 'conflict'};
  }
  if (response.status === 429) return {kind:'rejected',reason:'rate'};
  return {kind:'unknown'};
};
