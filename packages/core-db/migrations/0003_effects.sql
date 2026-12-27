CREATE TABLE audit_logs (
 id TEXT PRIMARY KEY NOT NULL, actor_id TEXT NOT NULL REFERENCES principals(id) ON DELETE RESTRICT,
 action TEXT NOT NULL, resource_id TEXT, result TEXT NOT NULL, request_id TEXT, created_at INTEGER NOT NULL);
CREATE TABLE outbox_events (
 id TEXT PRIMARY KEY NOT NULL, event_type TEXT NOT NULL, resource_id TEXT NOT NULL,
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), created_at INTEGER NOT NULL, published_at INTEGER);
CREATE INDEX outbox_ready ON outbox_events(published_at,created_at);
CREATE TABLE idempotency_keys (
 principal_id TEXT NOT NULL REFERENCES principals(id) ON DELETE RESTRICT,
 operation TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL,
 response_json TEXT NOT NULL CHECK(json_valid(response_json)), expires_at INTEGER NOT NULL,
 PRIMARY KEY(principal_id,operation,key));
