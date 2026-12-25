import { Hono } from 'hono';
import type { JWTVerifyGetKey } from 'jose';
import { CoreError, CoreLinks, normalizeDestination } from '@shoug-link/core-db';
import type { AccessOwner, CoreD1 } from '@shoug-link/core-db';
import type { AdminProblem } from '@shoug-link/admin-contract';
import { accessKeys, validAccessConfig, verifyOwnerAssertion } from './access.js';
import type { AccessConfig } from './access.js';
import { createInput, linkId, openapi } from './contracts.js';
export { openapi };

const API = '/api/v1';
const BODY_MAX = 16_384;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const safeHeaders = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer','Content-Security-Policy':"frame-ancestors 'none'"};

type ApiContext = { requestId: string; owner: AccessOwner };
type OwnerAction = 'links:read' | 'links:create';
type LinkStatus = 'active' | 'paused' | 'deleted';
type LinkRow = { id: string; slug: string; hostname: string; destination_url: string; status: LinkStatus;
  revision: number; created_at: number };
const problems = {
  invalid:[400,'Bad Request','Invalid request'], auth:[401,'Unauthorized','Authentication required'],
  forbidden:[403,'Forbidden','Permission missing'], missing:[404,'Not Found','Link not found'],
  conflict:[409,'Conflict','Conflict'], tooLarge:[413,'Content Too Large','Request body too large'],
  media:[415,'Unsupported Media Type','Unsupported request media type'], input:[422,'Unprocessable Content','Invalid input'],
  internal:[500,'Internal Server Error','Internal failure'], unavailable:[503,'Service Unavailable','Temporarily unavailable'],
} as const;

function problem(requestId: string, kind: keyof typeof problems, code: string): Response {
  const [status,title,detail] = problems[kind];
  const body: AdminProblem = {type:'about:blank',title,status,code,detail,requestId};
  return Response.json(body,{status,headers:{...safeHeaders,'Content-Type':'application/problem+json',
    ...(kind === 'auth' ? {'WWW-Authenticate':'Bearer'} : {})}});
}

function linkResponse(row: LinkRow, status: 200 | 201) {
  // Domain comes from the provisioned Core DB, never the request Host or a forwarded URL.
  if (row.hostname.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(row.hostname)) {
    throw new Error('Invalid canonical domain');
  }
  const {id, slug, destination_url:destinationUrl, status:linkStatus, revision} = row;
  return Response.json({id,slug,destinationUrl,status:linkStatus,revision,
    shortUrl:`https://${row.hostname}/${slug}`,createdAt:new Date(row.created_at).toISOString()},
  {status,headers:{...safeHeaders,ETag:`"sl-${id}-v${revision}"`,
    ...(status === 201 ? {Location:`${API}/links/${id}`} : {})}});
}

class RequestProblem extends Error {
  constructor(readonly kind: keyof typeof problems, readonly code: string) { super(code); }
}

async function readBody(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';',1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new RequestProblem('media','json_required');
  }
  if (request.headers.get('content-encoding') && request.headers.get('content-encoding') !== 'identity') {
    throw new RequestProblem('media','content_encoding_not_supported');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new RequestProblem('invalid','empty_body');
  const chunks = new Uint8Array(BODY_MAX);
  let used = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (part.value.byteLength > BODY_MAX - used) {
        void reader.cancel().catch(() => undefined);
        throw new RequestProblem('tooLarge','body_too_large');
      }
      chunks.set(part.value, used);
      used += part.value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(chunks.subarray(0,used))) as unknown;
  } catch (error) {
    if (error instanceof RequestProblem) throw error;
    throw new RequestProblem('invalid','malformed_json');
  } finally { reader.releaseLock(); }
}

const principalFilter = `a.type='owner' AND a.enabled=1 AND a.external_issuer=? AND a.external_subject=?
  AND EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission=?)`;

export function createExternalAdminApi(config: AccessConfig, db: CoreD1, getVerificationKey?: JWTVerifyGetKey) {
  const app = new Hono<{Variables:ApiContext}>();
  const core = new CoreLinks(db);
  app.use(`${API}/*`, async (c,next) => {
    const requestId = crypto.randomUUID();
    c.set('requestId',requestId);
    if (!validAccessConfig(config)) return problem(requestId,'unavailable','access_not_configured');
    const request = c.req.raw;
    if (new URL(request.url).origin !== config.origin) return problem(requestId,'missing','not_found');
    // This public contract is OAuth Bearer only; cookie + CSRF belongs to /internal/api (not wired here).
    if (request.headers.has('cookie') || request.headers.has('cf-access-client-id') ||
      request.headers.has('cf-access-client-secret') || request.headers.get('sec-fetch-site') === 'cross-site' ||
      (request.headers.has('origin') && request.headers.get('origin') !== config.origin)) {
      return problem(requestId,'forbidden','external_client_only');
    }
    const bearer = request.headers.get('authorization') ?? '';
    const assertion = request.headers.get('cf-access-jwt-assertion');
    if (!/^Bearer [A-Za-z0-9._~+/=-]{1,8192}$/i.test(bearer) || !assertion) {
      return problem(requestId,'auth','access_required');
    }
    let owner: AccessOwner | null;
    try {
      owner = await verifyOwnerAssertion(assertion,config,getVerificationKey ?? accessKeys(config.issuer));
    } catch { return problem(requestId,'unavailable','access_verification_unavailable'); }
    if (!owner) return problem(requestId,'auth','access_required');
    c.set('owner',owner);
    return next();
  });

  const principal = (owner: AccessOwner, action: OwnerAction) => db.prepare(
    `SELECT a.id FROM principals a WHERE ${principalFilter}`,
  ).bind(owner.issuer,owner.subject,action).first<{id:string}>();

  app.get(`${API}/links/:id`, async c => {
    const requestId = c.get('requestId');
    const owner = c.get('owner');
    if (!await principal(owner,'links:read')) return problem(requestId,'forbidden','links_read_denied');
    const id = linkId.safeParse(c.req.param('id'));
    if (!id.success) return problem(requestId,'missing','not_found');
    const row = await db.prepare(`SELECT l.id,p.normalized_slug AS slug,d.hostname,l.destination_url,l.status,l.revision,l.created_at
      FROM links l JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1 JOIN domains d ON d.id=p.domain_id
      WHERE l.id=? AND EXISTS (SELECT 1 FROM principals a WHERE ${principalFilter})`,
    ).bind(id.data,owner.issuer,owner.subject,'links:read').first<LinkRow>();
    return row ? linkResponse(row,200) : problem(requestId,'missing','not_found');
  });

  app.post(`${API}/links`, async c => {
    const requestId = c.get('requestId');
    const accessOwner = c.get('owner');
    const actor = await principal(accessOwner,'links:create');
    if (!actor) return problem(requestId,'forbidden','links_create_denied');
    const idempotencyKey = c.req.header('idempotency-key') ?? '';
    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) return problem(requestId,'invalid','idempotency_key_required');
    const input = createInput.safeParse(await readBody(c.req.raw));
    if (!input.success) return problem(requestId,'input','invalid_link');
    const destination = normalizeDestination(input.data.destinationUrl);
    const receipt = await core.create({actorId:actor.id,idempotencyKey,accessOwner,requestId},input.data);
    if (!receipt.domainHostname) throw new Error('Admin creation receipt has no canonical domain');
    return linkResponse({id:receipt.id,slug:receipt.slug,hostname:receipt.domainHostname,destination_url:destination,
      status:receipt.status,revision:receipt.revision,created_at:receipt.updatedAt},201);
  });

  app.onError((error,c) => {
    const requestId = c.get('requestId') ?? crypto.randomUUID();
    if (error instanceof RequestProblem) return problem(requestId,error.kind,error.code);
    if (error instanceof CoreError) {
      switch (error.code) {
        case 'forbidden':return problem(requestId,'forbidden','links_create_denied');
        case 'slug-taken':return problem(requestId,'conflict','slug_taken');
        case 'idempotency-conflict':return problem(requestId,'conflict','idempotency_conflict');
        case 'invalid-input':return problem(requestId,'input','invalid_link');
        case 'ineligible':return problem(requestId,'input','domain_unavailable');
        case 'slug-exhausted':return problem(requestId,'unavailable','slug_unavailable');
      }
    }
    return problem(requestId,'internal','unexpected_failure');
  });
  app.notFound(c => problem(c.get('requestId') ?? crypto.randomUUID(),'missing','not_found'));
  return app;
}

type WorkerEnv = { CORE_DB?: CoreD1; ADMIN_API_ENABLED?: string; ADMIN_ORIGIN?: string;
  ACCESS_ISSUER?: string; ACCESS_AUDIENCE?: string; ACCESS_OWNER_SUBJECT?: string };
type WorkerContext = { access?: { aud?: string } };
export default {
  fetch(request: Request, env: WorkerEnv, ctx?: WorkerContext): Response | Promise<Response> {
    if (env.ADMIN_API_ENABLED !== 'true' || !env.CORE_DB || !env.ADMIN_ORIGIN || !env.ACCESS_ISSUER ||
      !env.ACCESS_AUDIENCE || !env.ACCESS_OWNER_SUBJECT) {
      return problem(crypto.randomUUID(),'unavailable','access_not_configured');
    }
    // This is the platform's per-invocation admission result, not a header or a JWT claim.
    // Missing context (including Service Binding and Static Assets router paths) does not fall back.
    if (ctx?.access?.aud !== env.ACCESS_AUDIENCE) {
      return problem(crypto.randomUUID(),'auth','access_required');
    }
    return createExternalAdminApi({origin:env.ADMIN_ORIGIN,issuer:env.ACCESS_ISSUER,audience:env.ACCESS_AUDIENCE,
      ownerSubject:env.ACCESS_OWNER_SUBJECT},env.CORE_DB).fetch(request);
  },
};
