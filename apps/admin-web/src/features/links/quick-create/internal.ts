import { historyDetail, link, type LinkBody } from '@shoug-link/admin-contract/links';
import { createdReceipt, type CreateInput, type CreateLink } from './model.ts';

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

// Avoid confusing a failed, read-only security check with a possibly
// committed mutation. Other callers can still handle this as a normal Error.
export class MutationNotSentError extends Error {}

export function fitsMutationBody(body: object) {
  // The Admin Worker caps the entire JSON body, including UTF-8 and escapes.
  return new TextEncoder().encode(JSON.stringify(body)).byteLength <= 16_384;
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
  const approval=method==='POST' && /^\/internal\/api\/approvals\/[a-f0-9-]{36}\/(?:approve|reject)$/.test(path);
  if (!approval && !webhook && !health && !catalogEdit && !aliasRoute && !usageRoute && !rules && !catalog && !links) throw Error('Invalid route');
  const signal = AbortSignal.timeout(15000);
  const headers = {'X-Shoug-Web':'1'};
  let token: string;
  try {
    const csrf = await fetch('/internal/api/csrf',{...options,headers,signal});
    if (csrf.status !== 200 || !json(csrf)) return {sent:false,response:csrf};
    const parsed = await csrf.json();
    if (typeof parsed?.token !== 'string' || !/^\d{10}\.[0-9a-f]{64}$/.test(parsed.token)) throw Error('Invalid CSRF response');
    token = parsed.token;
  } catch {
    // No unsafe request has been attempted. In particular, a timeout while
    // obtaining the proof cannot have changed any link.
    throw new MutationNotSentError('Could not obtain the CSRF proof');
  }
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

function matchesAssignment(item: Pick<LinkBody, 'folderId' | 'tagIds'>, input: CreateInput) {
  const tags = item.tagIds ?? [];
  return (item.folderId ?? null) === (input.folderId ?? null) &&
    tags.length === (input.tagIds?.length ?? 0) && tags.every(id => input.tagIds?.includes(id));
}

function matchesLimit(limit: LinkBody['usageLimit'] | null, oneUse?: boolean) {
  return oneUse ? limit?.maxCount === 1 && limit.requiresConfirmation : limit == null;
}

// The 201 omits the description and domain ID. The immutable first version
// can confirm both even after a lost response and a subsequent edit.
async function matchesCreation(item: LinkBody, input: CreateInput) {
  const response = await fetch('/internal/api/links/' + item.id + '/versions/1', {
    ...options, headers: { 'X-Shoug-Web': '1' }, signal: AbortSignal.timeout(15000),
  });
  if (response.status !== 200 || !json(response)) return false;
  const version = historyDetail.parse(await response.json());
  const { snapshot } = version;
  return version.version === 1 && version.changeType === 'create' && version.restoredFromVersion === null &&
    version.createdAt === item.createdAt && snapshot.slug === item.slug && snapshot.status === item.status &&
    snapshot.destinationUrl === item.destinationUrl && snapshot.title === (input.title ?? '') &&
    snapshot.description === (input.description ?? null) && matchesAssignment(snapshot, input) &&
    matchesLimit(snapshot.usageLimit, input.oneUse) && (!input.domain || snapshot.domainId === input.domain.id);
}

export const internalCreate: CreateLink = async ({ password, ...input }) => {
  const { destinationUrl, idempotencyKey, oneUse, title, slug, description, folderId, tagIds, domain } = input;
  const payload = { destinationUrl, password, title, slug, description, folderId, tagIds, domainId: domain?.id,
    ...(oneUse && { usageLimit: { maxCount: 1, requiresConfirmation: true } }) };
  if (!fitsMutationBody(payload)) return { kind: 'rejected', reason: 'size' };
  const {sent,response} = await webMutation('/internal/api/links','POST',idempotencyKey,payload);
  if (!sent) return response.status === 401 || response.status === 403
    ? {kind:'rejected',reason:'auth'} : {kind:'unknown'};
  if (response.status === 201) {
    const unconfirmed = description || folderId || tagIds?.length || domain
      ? { kind: 'unknown', settings: true } as const : { kind: 'unknown' } as const;
    if (!json(response)) return unconfirmed;
    const body = await response.json().catch(() => null);
    const parsed = link.safeParse(body);
    if (!parsed.success) return unconfirmed;
    const item = parsed.data;
    const location = response.headers.get('location');
    if (location !== null && location !== '/internal/api/links/' + item.id) return unconfirmed;
    const receipt = createdReceipt({ ...item, etag: response.headers.get('etag') ?? '' }, slug, domain);
    if (!receipt || body.shortUrl !== receipt.shortUrl || body.destinationUrl !== new URL(destinationUrl).href ||
        !matchesLimit(item.usageLimit, oneUse) || item.passwordProtected !== (password === undefined ? undefined : true) ||
        item.status !== 'active' || !matchesAssignment(item, input)) return unconfirmed;
    if ((description !== undefined || domain) && !await matchesCreation(item, input).catch(() => false)) return unconfirmed;
    return { kind: 'created', ...receipt };
  }
  // Access may expire after commit. Preserve the original key for ambiguous retries.
  if (response.status === 413 && (await response.json().catch(() => null))?.code === 'body_too_large') {
    return { kind: 'rejected', reason: 'size' };
  }
  if (response.status === 422) {
    const problem = await response.json().catch(() => null);
    if (problem?.code === 'domain_unavailable') return { kind: 'rejected', reason: 'domain' };
    return { kind: 'rejected', reason: problem?.code === 'invalid_classification' ? 'classification' : 'invalid' };
  }
  if (response.status === 409) {
    const problem = await response.json().catch(() => null);
    return {kind:'rejected',reason:problem?.code === 'slug_taken' ? 'slug' : 'conflict'};
  }
  if (response.status === 429) return {kind:'rejected',reason:'rate'};
  return {kind:'unknown'};
};
