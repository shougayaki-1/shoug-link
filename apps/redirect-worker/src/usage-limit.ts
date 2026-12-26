import { confirmationForm, confirmationKey, verifyConfirmation } from './confirmation.js';

interface Statement {
  bind(...values: (number | string)[]): Statement;
  first<T>(): Promise<T | null>;
}

export interface UsageEnv {
  CORE_DB: { prepare(sql: string): Statement };
  STRICT_LIMITS_ENABLED?: string;
  CONFIRMATION_SECRET?: string;
}

export interface UsageRow {
  link_id: string;
  max_count: number | null;
  used_count: number | null;
  requires_confirmation: number | null;
  revision: number | null;
  url_id: string;
  destination_url: string;
  expires_at: number | null;
}

// Use the database clock for the actual grant. SQLite's 'now' is constant
// throughout this statement, even if an earlier read queued behind a writer.
const dbTime = "(CAST(strftime('%s','now') AS INTEGER)*1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";

// The same link-wide counter guards all public URLs. Confirmations also compare
// the signed pre-grant value so a submitted form can issue at most one grant.
const GRANT = `
  UPDATE link_usage_limits SET used_count = used_count + 1, updated_at = ${dbTime}
  WHERE link_id = ? AND max_count = ? AND requires_confirmation = ?
    AND used_count < max_count
    AND (requires_confirmation = 0 OR (used_count = ? AND ? > ${dbTime}))
    AND EXISTS (
      SELECT 1 FROM links AS l
      JOIN public_urls AS p ON p.link_id = l.id
      JOIN domains AS d ON d.id = p.domain_id
      WHERE l.id = link_usage_limits.link_id AND l.revision = ? AND l.destination_url = ?
        AND l.status = 'active' AND l.deleted_at IS NULL AND l.query_policy = 'discard'
        AND (l.starts_at IS NULL OR l.starts_at <= ${dbTime})
        AND (l.expires_at IS NULL OR l.expires_at > ${dbTime})
        AND p.id = ? AND p.normalized_slug = ? AND p.enabled = 1 AND p.deleted_at IS NULL
        AND d.hostname = ? AND d.status = 'active' AND d.verified_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM redirect_rules WHERE link_id=l.id)
        AND NOT EXISTS (SELECT 1 FROM domains WHERE hostname = ?)
    )
  RETURNING used_count`;

export async function limitedRedirect(
  request: Request, env: UsageEnv, link: UsageRow, host: string, slug: string,
  destination: URL, headers: Headers,
): Promise<Response | 400 | 410 | 503> {
  const { max_count: max, used_count: used, requires_confirmation: confirm, revision } = link;
  if (
    env.STRICT_LIMITS_ENABLED !== 'true' || !link.link_id || !link.url_id ||
    revision === null || !Number.isSafeInteger(revision) || revision < 1 ||
    max === null || !Number.isSafeInteger(max) || max < 1 ||
    used === null || !Number.isSafeInteger(used) || used < 0 ||
    (confirm !== 0 && confirm !== 1) || (max === 1 && confirm !== 1)
  ) return 503;
  if (used >= max) return 410;
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });

  let validUntil = 0;
  if (confirm === 1) {
    const key = await confirmationKey(env.CONFIRMATION_SECRET);
    if (!key) return 503;
    const target = { host, slug, urlId: link.url_id, linkId: link.link_id, revision, used, max };
    if (request.method === 'GET') return confirmationForm(request, target, key, headers);
    const expiry = await verifyConfirmation(request, target, key);
    if (expiry === null) return 400;
    validUntil = expiry;
  } else if (request.method !== 'GET') {
    return 400;
  }

  const result = await env.CORE_DB.prepare(GRANT).bind(
    link.link_id, max, confirm, used, validUntil, revision, link.destination_url, link.url_id,
    slug, host, destination.hostname.replace(/\.+$/, ''),
  ).first<{ used_count: number }>();
  if (!result) return 410;
  if (!Number.isSafeInteger(result.used_count) || result.used_count < 1 || result.used_count > max) return 503;
  // An issued grant is never refunded, including after a lost response.
  if (link.expires_at !== null && Date.now() >= link.expires_at) return 410;
  headers.set('Location', destination.href);
  return new Response(null, { status: confirm === 1 ? 303 : 302, headers });
}
