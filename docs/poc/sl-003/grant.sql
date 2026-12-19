UPDATE link_usage_limits SET used_count = used_count + 1
WHERE link_id = ? AND used_count < max_count
  AND EXISTS (
    SELECT 1 FROM links l
    JOIN public_urls p ON p.link_id = l.id
    JOIN domains d ON d.id = p.domain_id
    WHERE l.id = link_usage_limits.link_id AND l.revision = ?
      AND l.status = 'active' AND (l.starts_at IS NULL OR l.starts_at <= ?)
      AND (l.expires_at IS NULL OR l.expires_at > ?)
      AND d.hostname = ? AND d.active = 1
      AND p.normalized_slug = ? AND p.enabled = 1 AND p.deleted_at IS NULL
  )
RETURNING used_count;
