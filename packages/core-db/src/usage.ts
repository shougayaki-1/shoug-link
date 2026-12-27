import { NO_REDIRECT_RULES } from './rules.js';

export type UsageLimit = { maxCount: number; requiresConfirmation: boolean };
export type UsageChange =
  | { action: 'put'; limit: UsageLimit; confirmExhausted?: true }
  | { action: 'delete' }
  | { action: 'reset'; confirmReset: true; expectedUsedCount: number };

export const usagePermissions = {
  'admin-v1-usage-put': 'links:update',
  'admin-v1-usage-delete': 'links:update',
  'admin-v1-usage-reset': 'links:update',
} as const;

export function validUsageLimit(limit: UsageLimit) {
  return Number.isSafeInteger(limit?.maxCount) && limit.maxCount >= 1 &&
    typeof limit.requiresConfirmation === 'boolean' && (limit.maxCount !== 1 || limit.requiresConfirmation);
}

// Configuration only. Grants are never historical settings and never restored.
export const SNAPSHOT_USAGE = `(SELECT json_object('maxCount', max_count, 'requiresConfirmation',
  json(CASE WHEN requires_confirmation = 1 THEN 'true' ELSE 'false' END))
  FROM link_usage_limits WHERE link_id = l.id)`;

export const USAGE_PERMITTED = `a.id=? AND a.type='owner' AND a.enabled=1
  AND a.external_issuer=? AND a.external_subject=? AND CAST(strftime('%s','now') AS INTEGER) < ?
  AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:read')
  AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:update')`;

// A fresh audit row is the anchor for the revision, settings and version.
// Re-read count under the batch lock. A redirect need not change revision.
export const USAGE_ANCHOR = `INSERT INTO audit_logs(id,actor_id,action,resource_id,result,request_id,created_at)
  SELECT ?,?,?,l.id,'applied',?,? FROM links l
    JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1
    LEFT JOIN link_usage_limits u ON u.link_id=l.id
    WHERE l.id=? AND l.revision=? AND l.status<>'deleted' AND l.deleted_at IS NULL
      AND p.enabled=1 AND p.deleted_at IS NULL
      AND EXISTS(SELECT 1 FROM principals a WHERE ${USAGE_PERMITTED})
      AND CASE ?
        WHEN 'put' THEN ${NO_REDIRECT_RULES} AND (?=1 OR ?>COALESCE(u.used_count,l.retained_usage_count))
        WHEN 'reset' THEN u.used_count=?
        WHEN 'delete' THEN u.link_id IS NOT NULL
        ELSE 0 END`;

const anchored = 'EXISTS (SELECT 1 FROM audit_logs WHERE id=?)';
export const usageChanges = {
  put: `INSERT INTO link_usage_limits(link_id,max_count,used_count,requires_confirmation,updated_at)
    SELECT id,?,retained_usage_count,?,? FROM links WHERE id=? AND ${anchored}
    ON CONFLICT(link_id) DO UPDATE SET max_count=excluded.max_count,
      requires_confirmation=excluded.requires_confirmation,updated_at=excluded.updated_at`,
  delete: `DELETE FROM link_usage_limits WHERE link_id=? AND ${anchored}`,
  reset: `UPDATE link_usage_limits SET used_count=0,updated_at=? WHERE link_id=? AND ${anchored}`,
};
