-- Disjoint from the create/edit/restore cursor in 0008. Older consumers can
-- keep using that index while this reader also visits unprocessed releases.
CREATE INDEX outbox_metadata_releases ON outbox_events(created_at,id)
  WHERE metadata_staged_at IS NULL AND event_type IN ('link.usage.delete','link.password.delete');
