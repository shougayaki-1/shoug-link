import { normalizedPassword } from './password.js';
import { NO_REDIRECT_RULES } from './rules.js';

export type Enrollment = { password: string; intentSecret: string };
export type PasswordIntent = { digest: string; matches: (stored: string) => Promise<boolean> };
const encoder = new TextEncoder();
const unhex = (v: string) => Uint8Array.from(v.match(/../g)!, pair => Number.parseInt(pair, 16));

// A bare request hash would turn each receipt into a fast password verifier.
// Scope the MAC to a single attempt and use a separate, Admin-only 256-bit key.
// A rotated key makes outstanding replays conflict instead of executing twice.
export async function passwordIntent(enrollment: Enrollment, scope: { actorId: string; idempotencyKey: string },
  operation: string, settingsDigest: string): Promise<PasswordIntent | null> {
  const password = normalizedPassword(enrollment.password);
  if (!password || !/^[0-9a-f]{64}$/.test(enrollment.intentSecret)) return null;
  const key = await crypto.subtle.importKey('raw', unhex(enrollment.intentSecret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const data = encoder.encode(JSON.stringify([
    'password-intent-v1', scope.actorId, scope.idempotencyKey, operation, settingsDigest, password,
  ]));
  const signature = await crypto.subtle.sign('HMAC', key, data);
  const digest = Array.from(new Uint8Array(signature), n => n.toString(16).padStart(2, '0')).join('');
  return { digest, matches: async stored => /^[0-9a-f]{64}$/.test(stored) &&
    crypto.subtle.verify('HMAC', key, unhex(stored), data) };
}

export const PASSWORD_PERMISSION = `AND EXISTS (SELECT 1 FROM principal_permissions
  WHERE principal_id=a.id AND permission='links:password')`;
export const PASSWORD_PERMITTED = `a.id=? AND a.type='owner' AND a.enabled=1
  AND a.external_issuer=? AND a.external_subject=? AND CAST(strftime('%s','now') AS INTEGER) < ?
  AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:read')
  AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:update')
  ${PASSWORD_PERMISSION}`;
export const PASSWORD_ANCHOR = `INSERT INTO audit_logs(id,actor_id,action,resource_id,result,request_id,created_at)
  SELECT ?,?,?,l.id,'applied',?,? FROM links l
    JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1
    WHERE l.id=? AND l.revision=? AND l.status<>'deleted' AND l.deleted_at IS NULL
      AND p.enabled=1 AND p.deleted_at IS NULL
      AND EXISTS(SELECT 1 FROM principals a WHERE ${PASSWORD_PERMITTED})
      AND CASE WHEN ?=1 THEN ${NO_REDIRECT_RULES}
        ELSE EXISTS(SELECT 1 FROM link_credentials WHERE link_id=l.id) END`;
export const SET_PASSWORD = `INSERT INTO link_credentials(link_id,credential_revision,hash_version,salt,password_hash,updated_at)
    SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM audit_logs WHERE id=?)
    ON CONFLICT(link_id) DO UPDATE SET credential_revision=excluded.credential_revision,
      hash_version=excluded.hash_version,salt=excluded.salt,password_hash=excluded.password_hash,
      updated_at=excluded.updated_at,attempts_json='[]'`;
export const REMOVE_PASSWORD = `DELETE FROM link_credentials WHERE link_id=?
    AND EXISTS (SELECT 1 FROM audit_logs WHERE id=?)`;
