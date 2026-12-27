-- Independent delivery cursor. The shared publication marker also serves other consumers.
ALTER TABLE outbox_events ADD COLUMN metadata_staged_at INTEGER;
CREATE INDEX outbox_metadata_pending ON outbox_events(created_at,id)
  WHERE metadata_staged_at IS NULL AND event_type IN ('link.create','link.edit','link.restore');
CREATE TABLE jobs (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK(length(type) BETWEEN 1 AND 48),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  status TEXT NOT NULL CHECK(status IN ('queued','running','completed','superseded','failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
  scheduled_at INTEGER NOT NULL, dispatch_at INTEGER NOT NULL,
  lease_token TEXT, lease_until INTEGER,
  last_error TEXT CHECK(length(last_error) BETWEEN 1 AND 48),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  CHECK((status='running')=(lease_token IS NOT NULL)),
  CHECK((status='running')=(lease_until IS NOT NULL))
);
CREATE INDEX jobs_due ON jobs(type,dispatch_at,id) WHERE status IN ('queued','running');
CREATE TABLE link_metadata (
  link_id TEXT PRIMARY KEY NOT NULL REFERENCES links(id) ON DELETE RESTRICT,
  source_revision INTEGER NOT NULL CHECK(source_revision>=1),
  title TEXT CHECK(length(title) BETWEEN 1 AND 512),
  description TEXT CHECK(length(description) BETWEEN 1 AND 4096),
  site_name TEXT CHECK(length(site_name) BETWEEN 1 AND 256),
  fetched_at INTEGER NOT NULL,
  CHECK(title IS NOT NULL OR description IS NOT NULL OR site_name IS NOT NULL),
  FOREIGN KEY(link_id,source_revision) REFERENCES link_versions(link_id,version) ON DELETE RESTRICT
);
