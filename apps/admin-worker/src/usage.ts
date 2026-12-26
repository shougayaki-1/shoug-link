import { linkId, resetUsageInput, setUsageInput, usageReceipt, usageView } from '@shoug-link/admin-contract/links';
import { CoreLinks, type UsageChange } from '@shoug-link/core-db';
import type { Context, Hono } from 'hono';
import type { AdminD1, ApiContext, AliasHelpers } from './index.js';

type Variables = { Variables: ApiContext };
type UsageRow = {
  id: string | null; revision: number; max_count: number | null; requires_confirmation: number | null;
  used_count: number;
};

export function registerUsageRoutes(
  app: Hono<Variables>, db: AdminD1, base: string, helpers: AliasHelpers, enabled: boolean,
) {
  const { principalFilter, problem, readBody, safeHeaders, etag, parseRevision, IDEMPOTENCY_KEY } = helpers;
  const core = new CoreLinks(db);
  const path = base + '/links/:id/usage-limit';

  async function handle(c: Context<Variables>, action: 'get' | UsageChange['action']) {
    const requestId = c.get('requestId'), owner = c.get('owner');
    if (!enabled) return problem(requestId, 'unavailable', 'usage_limits_unavailable');
    const id = c.req.param('id') ?? '';
    if (!linkId.safeParse(id).success) return problem(requestId, 'missing', 'not_found');
    if (new URL(c.req.url).search || (action === 'delete' && c.req.raw.body !== null)) {
      return problem(requestId, 'invalid', 'unexpected_body_or_query');
    }
    const proof = [owner.issuer, owner.subject, owner.expiresAtSeconds];
    const denied = () => problem(requestId, 'forbidden', 'usage_limit_denied');
    if (action === 'get') {
      const row = await db.prepare(`SELECT l.id,l.revision,u.max_count,u.requires_confirmation,
          COALESCE(u.used_count,l.retained_usage_count) AS used_count
        FROM principals a LEFT JOIN links l ON l.id=? LEFT JOIN link_usage_limits u ON u.link_id=l.id
        WHERE ${principalFilter}`).bind(id, ...proof, 'links:read').first<UsageRow>();
      if (!row) return denied();
      if (!row.id) return problem(requestId, 'missing', 'not_found');
      // The parent ETag guards settings only. A grant changes the reported count independently.
      const body = usageView.parse({ linkId: id, revision: row.revision, usedCount: row.used_count,
        usageLimit: row.max_count === null ? null : {
          maxCount: row.max_count, requiresConfirmation: row.requires_confirmation === 1,
        } });
      return Response.json(body, { headers: { ...safeHeaders, ETag: etag(id, row.revision) } });
    }

    const authorize = () => db.prepare(`SELECT a.id FROM principals a WHERE ${principalFilter}
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:read')`)
      .bind(...proof, 'links:update').first<{ id: string }>();
    const actor = await authorize();
    if (!actor) return denied();
    const match = c.req.header('if-match');
    if (match === undefined) return problem(requestId, 'precondition', 'if_match_required');
    const revision = parseRevision(match, id);
    if (revision === null) return problem(requestId, 'stale', 'revision_mismatch');
    const idempotencyKey = c.req.header('idempotency-key') ?? '';
    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) return problem(requestId, 'invalid', 'idempotency_key_required');

    let change: UsageChange;
    if (action === 'put') {
      const input = setUsageInput.safeParse(await readBody(c.req.raw));
      if (!input.success) return problem(requestId, 'input', 'invalid_usage_limit');
      const { confirmExhausted, ...limit } = input.data;
      change = { action, limit, confirmExhausted };
    } else if (action === 'reset') {
      const input = resetUsageInput.safeParse(await readBody(c.req.raw));
      if (!input.success) return problem(requestId, 'input', 'invalid_usage_reset');
      change = { action, ...input.data };
    } else change = { action };
    const receipt = await core.changeUsageLimit({ actorId: actor.id, accessOwner: owner, idempotencyKey, requestId },
      id, revision, change);
    if ((await authorize())?.id !== actor.id) return denied();
    if (receipt.id !== id || receipt.revision !== revision + 1) throw new Error('Invalid usage receipt');
    const body = usageReceipt.parse({ linkId: id, revision: receipt.revision, usageLimit: receipt.usageLimit });
    return Response.json(body, { headers: { ...safeHeaders, ETag: etag(id, receipt.revision) } });
  }

  app.get(path, c => handle(c, 'get'));
  app.put(path, c => handle(c, 'put'));
  app.delete(path, c => handle(c, 'delete'));
  app.post(path + '/reset', c => handle(c, 'reset'));
}
