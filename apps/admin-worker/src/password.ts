import { linkId, passwordStatus, setPasswordInput } from '@shoug-link/admin-contract/links';
import { CoreLinks } from '@shoug-link/core-db';
import type { Context, Hono } from 'hono';
import type { AdminD1, ApiContext, AliasHelpers } from './index.js';

type Variables = { Variables: ApiContext };
export type PasswordConfig = { passwordProtectionEnabled?: boolean; passwordIntentSecret?: string };

export function passwordKey(config: PasswordConfig) {
  const secret = config.passwordIntentSecret;
  return config.passwordProtectionEnabled === true && secret && /^[0-9a-f]{64}$/.test(secret) ? secret : undefined;
}

export function registerPasswordRoutes(app: Hono<Variables>, db: AdminD1, base: string, helpers: AliasHelpers) {
  const { principalFilter, problem, readBody, safeHeaders, etag, parseRevision, IDEMPOTENCY_KEY } = helpers;
  const core = new CoreLinks(db);
  const path = base + '/links/:id/password';

  async function handle(c: Context<Variables>, action: 'get' | 'put' | 'delete') {
    const requestId = c.get('requestId'), owner = c.get('owner');
    const intentSecret = c.get('passwordIntentSecret');
    if (!intentSecret) return problem(requestId, 'unavailable', 'password_protection_unavailable');
    const id = c.req.param('id') ?? '';
    if (!linkId.safeParse(id).success) return problem(requestId, 'missing', 'not_found');
    if (new URL(c.req.url).search || (action === 'delete' && c.req.raw.body !== null)) {
      return problem(requestId, 'invalid', 'unexpected_body_or_query');
    }
    const proof = [owner.issuer, owner.subject, owner.expiresAtSeconds];
    const denied = () => problem(requestId, 'forbidden', 'password_denied');
    const respond = (revision: number, passwordProtected: boolean) =>
      Response.json(passwordStatus.parse({ linkId: id, revision, passwordProtected }),
        { headers: { ...safeHeaders, ETag: etag(id, revision) } });
    if (action === 'get') {
      const row = await db.prepare(`SELECT l.id,l.revision,
          EXISTS(SELECT 1 FROM link_credentials WHERE link_id=l.id) AS protected
        FROM principals a LEFT JOIN links l ON l.id=? WHERE ${principalFilter}`)
        .bind(id, ...proof, 'links:read').first<{ id: string | null; revision: number; protected: number }>();
      if (!row) return denied();
      if (!row.id) return problem(requestId, 'missing', 'not_found');
      return respond(row.revision, row.protected === 1);
    }

    const authorize = () => db.prepare(`SELECT a.id FROM principals a WHERE ${principalFilter}
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:read')
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:update')`)
      .bind(...proof, 'links:password').first<{ id: string }>();
    const actor = await authorize();
    if (!actor) return denied();
    const match = c.req.header('if-match');
    if (match === undefined) return problem(requestId, 'precondition', 'if_match_required');
    const revision = parseRevision(match, id);
    if (revision === null) return problem(requestId, 'stale', 'revision_mismatch');
    const idempotencyKey = c.req.header('idempotency-key') ?? '';
    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) return problem(requestId, 'invalid', 'idempotency_key_required');

    let enrollment = null;
    if (action === 'put') {
      const input = setPasswordInput.safeParse(await readBody(c.req.raw));
      if (!input.success) return problem(requestId, 'input', 'invalid_password');
      enrollment = { password: input.data.password, intentSecret };
    }
    const receipt = await core.changePassword({ actorId: actor.id, accessOwner: owner, idempotencyKey, requestId },
      id, revision, enrollment);
    if ((await authorize())?.id !== actor.id) return denied();
    if (receipt.id !== id || receipt.revision !== revision + 1 || receipt.passwordProtected !== (action === 'put')) {
      throw new Error('Invalid password change receipt');
    }
    return respond(receipt.revision, receipt.passwordProtected);
  }

  app.get(path, c => handle(c, 'get'));
  app.put(path, c => handle(c, 'put'));
  app.delete(path, c => handle(c, 'delete'));
}
