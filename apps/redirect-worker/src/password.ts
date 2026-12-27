import { normalizedPassword, validVerifier, verifyPassword, type Verifier } from '@shoug-link/core-db/password';
import { confirmationForm, confirmationKey, verifyConfirmation } from './confirmation.js';
import type { UsageEnv, UsageRow } from './usage-limit.js';

export const dbTime = "(CAST(strftime('%s','now') AS INTEGER)*1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";

// A single authoritative budget is shared by every alias and location.
// Store only random challenge nonces and database timestamps. With 5 credits
// per rolling minute, at most 25 reservations survive a five-minute form TTL.
const RESERVE = `
  UPDATE link_credentials SET attempts_json = json_insert(
    (SELECT json_group_array(json(value)) FROM json_each(attempts_json)
      WHERE json_extract(value,'$.at') > ${dbTime} - 300000),
    '$[#]',json_object('at',${dbTime},'nonce',?))
  WHERE link_id=? AND credential_revision=? AND hash_version=1
    AND ${dbTime} < ? AND ? <= ${dbTime} + 300000
    AND NOT EXISTS (SELECT 1 FROM json_each(attempts_json)
      WHERE json_extract(value,'$.nonce')=? OR json_type(value,'$.at') IS NOT 'integer'
        OR json_type(value,'$.nonce') IS NOT 'text' OR length(json_extract(value,'$.nonce'))<>64
        OR json_extract(value,'$.nonce') GLOB '*[^a-f0-9]*')
    AND (SELECT count(*) FROM json_each(attempts_json)
      WHERE json_extract(value,'$.at') > ${dbTime} - 60000) < 5
    AND EXISTS(SELECT 1 FROM links l JOIN public_urls p ON p.link_id=l.id JOIN domains d ON d.id=p.domain_id
      WHERE l.id=link_credentials.link_id AND l.revision=? AND l.status='active' AND l.deleted_at IS NULL
        AND (l.starts_at IS NULL OR l.starts_at<=${dbTime}) AND (l.expires_at IS NULL OR l.expires_at>${dbTime})
        AND p.id=? AND p.enabled=1 AND p.deleted_at IS NULL AND d.status='active' AND d.verified_at IS NOT NULL)
  RETURNING hash_version,salt,password_hash`;

export type Unlock = { credentialRevision: number; expiresAt: number };

export async function unlock(
  request: Request, env: UsageEnv, link: UsageRow, host: string, slug: string, headers: Headers,
): Promise<Response | 400 | 429 | 503 | Unlock> {
  const revision = link.credential_revision;
  if (env.PASSWORD_PROTECTION_ENABLED !== 'true' || !revision || revision < 1 || !Number.isSafeInteger(revision) ||
    !link.revision || revision > link.revision || link.hash_version !== 1) return 503;
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  const key = await confirmationKey(env.CONFIRMATION_SECRET);
  if (!key) return 503;
  const target = { host, slug, urlId: link.url_id, linkId: link.link_id, revision: link.revision,
    // Only explicit confirmation is tied to the observed grant count.
    // A valid password-only form can outlive another visitor's grant. Its
    // independent nonce is consumed once and GRANT still enforces the cap.
    used: link.requires_confirmation === 1 ? link.used_count ?? 0 : 0, max: link.max_count ?? 0,
    password: { credentialRevision: revision, confirm: link.requires_confirmation === 1 } };
  if (request.method === 'GET') return confirmationForm(request, target, key, headers);
  const form = await verifyConfirmation(request, target, key);
  if (!form || !form.password || !normalizedPassword(form.password)) return 400;
  // Reserve before the expensive KDF, including on failure or disconnect.
  // Reject clock skew that could leave the form valid after nonce pruning.
  const verifier = await env.CORE_DB.prepare(RESERVE).bind(
    form.nonce, link.link_id, revision, form.expiresAt, form.expiresAt, form.nonce, link.revision, link.url_id,
  ).first<Verifier>();
  if (!verifier) return 429;
  if (!validVerifier(verifier)) return 503;
  if (!await verifyPassword(form.password, verifier)) return 400;
  if (Date.now() >= form.expiresAt) return 400;
  return { credentialRevision: revision, expiresAt: form.expiresAt };
}
