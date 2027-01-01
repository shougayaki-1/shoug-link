-- Single-owner, one-use approval of an exact existing-link change. Payloads
-- are available only while pending and removed on a terminal transition.
CREATE TABLE pending_actions (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL REFERENCES principals(id) ON DELETE RESTRICT,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  resource TEXT NOT NULL,
  link_id TEXT NOT NULL REFERENCES links(id) ON DELETE RESTRICT,
  expected_revision INTEGER NOT NULL CHECK(typeof(expected_revision)='integer' AND expected_revision>0),
  kind TEXT NOT NULL CHECK(kind IN ('edit','status','trash','restore')),
  intent_key TEXT NOT NULL,
  intent_hash TEXT NOT NULL,
  payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)),
  status TEXT NOT NULL CHECK(status IN ('pending','applied','rejected','expired','stale')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  resolved_at INTEGER,
  applied_revision INTEGER,
  applied_version_id TEXT REFERENCES link_versions(id) ON DELETE RESTRICT,
  UNIQUE(actor_id,resource,intent_key),
  CHECK((status='pending' AND payload_json IS NOT NULL AND resolved_at IS NULL AND applied_revision IS NULL AND applied_version_id IS NULL)
    OR (status='applied' AND payload_json IS NULL AND resolved_at IS NOT NULL AND applied_revision=expected_revision+1 AND applied_version_id IS NOT NULL)
    OR (status IN ('rejected','expired','stale') AND payload_json IS NULL AND resolved_at IS NOT NULL AND applied_revision IS NULL AND applied_version_id IS NULL))
);
CREATE INDEX pending_actions_actor ON pending_actions(actor_id,resource,created_at);
CREATE INDEX pending_actions_expiry ON pending_actions(status,expires_at);
