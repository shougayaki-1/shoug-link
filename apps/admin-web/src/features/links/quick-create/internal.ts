import { parseShortUrl, type CreateLink } from './model.ts';

const options = {
  credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
  referrerPolicy: 'no-referrer',
} as const;

const json = (response: Response) =>
  response.headers.get('content-type')?.split(';')[0]?.trim() === 'application/json';

export const internalCreate: CreateLink = async ({destinationUrl,idempotencyKey}) => {
  const signal = AbortSignal.timeout(15000);
  const headers = {'X-Shoug-Web':'1'};
  const csrf = await fetch('/internal/api/csrf',{...options,headers,signal});
  if (csrf.status === 401 || csrf.status === 403) return {kind:'rejected',reason:'auth'};
  if (csrf.status !== 200 || !json(csrf)) return {kind:'unknown'};
  const {token} = await csrf.json();
  if (typeof token !== 'string' || !/^\d{10}\.[0-9a-f]{64}$/.test(token)) return {kind:'unknown'};

  const response = await fetch('/internal/api/links',{
    ...options, signal, method:'POST',
    headers:{...headers,'Content-Type':'application/json','X-CSRF-Token':token,'Idempotency-Key':idempotencyKey},
    body:JSON.stringify({destinationUrl}),
  });
  if (response.status === 201 && json(response)) {
    const link = await response.json();
    const shortUrl = parseShortUrl(link.shortUrl);
    if (shortUrl && link.revision === 1 && link.status === 'active' &&
        new URL(shortUrl).pathname === '/'+link.slug &&
        new URL(destinationUrl).href === link.destinationUrl) return {kind:'created',shortUrl};
  }
  // Access may expire after commit. Preserve the original key for ambiguous retries.
  if (response.status === 422) return {kind:'rejected',reason:'invalid'};
  if (response.status === 409) return {kind:'rejected',reason:'conflict'};
  if (response.status === 429) return {kind:'rejected',reason:'rate'};
  return {kind:'unknown'};
};
