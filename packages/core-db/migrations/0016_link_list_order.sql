-- Keyset pagination across all visible states. The existing status-leading
-- index cannot provide a single ordered stream across active and paused rows.
CREATE INDEX links_by_creation ON links(created_at,id);
CREATE INDEX links_by_update ON links(updated_at,id);
