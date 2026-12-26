-- Each consumer maintains its own durable cursor. No network trigger on a link write.
ALTER TABLE outbox_events ADD COLUMN webhook_staged_at INTEGER;
ALTER TABLE outbox_events ADD COLUMN webhook_stage_error TEXT CHECK(webhook_stage_error='invalid-event');
CREATE INDEX outbox_webhooks_pending ON outbox_events(created_at,id) WHERE webhook_staged_at IS NULL;
-- Only the host is visible. A path or query may itself contain a credential,
-- so the full endpoint and signing secret share an authenticated envelope.
CREATE TABLE webhooks (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL REFERENCES principals(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  host TEXT NOT NULL CHECK(length(host) BETWEEN 1 AND 253),
  generation INTEGER NOT NULL CHECK(generation>=1),
  key_version INTEGER NOT NULL CHECK(key_version>=1),
  nonce TEXT CHECK(length(nonce)=24),
  ciphertext TEXT CHECK(length(ciphertext) BETWEEN 32 AND 18000),
  revision INTEGER NOT NULL CHECK(revision>=1),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
  UNIQUE(key_version,nonce),
  CHECK((deleted_at IS NULL)=(nonce IS NOT NULL)),
  CHECK((deleted_at IS NULL)=(ciphertext IS NOT NULL)),
  CHECK(deleted_at IS NULL OR enabled=0)
);
CREATE INDEX webhook_owner ON webhooks(owner_id,id) WHERE deleted_at IS NULL;
CREATE TABLE webhook_subscriptions (
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK(event_type IN ('link.created','link.updated','link.deleted','link.expired',
    'link.limit_reached','link.unhealthy','link.recovered')),
  subscribed_at INTEGER NOT NULL, after_rowid INTEGER NOT NULL,
  PRIMARY KEY(webhook_id,event_type)
);
CREATE INDEX webhook_fanout ON webhook_subscriptions(event_type,webhook_id);
CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE RESTRICT,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('link.created','link.updated','link.deleted','link.expired',
    'link.limit_reached','link.unhealthy','link.recovered','webhook.test')),
  occurred_at INTEGER NOT NULL, link_id TEXT, link_revision INTEGER,
  status TEXT NOT NULL CHECK(status IN ('queued','running','delivered','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 6),
  total_attempts INTEGER NOT NULL DEFAULT 0 CHECK(total_attempts>=attempts),
  next_retry_at INTEGER, dispatch_at INTEGER NOT NULL,
  lease_token TEXT, lease_until INTEGER,
  last_error TEXT CHECK(last_error IN ('timeout','upstream','rejected','redirect','oversize','invalid-response','lease-expired','configuration')),
  status_code INTEGER CHECK(status_code BETWEEN 100 AND 599),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE(webhook_id,event_id),
  CHECK((event_type='webhook.test')=(link_id IS NULL)),
  CHECK((event_type='webhook.test')=(link_revision IS NULL)),
  CHECK(link_revision IS NULL OR link_revision>0),
  CHECK((status='queued')=(next_retry_at IS NOT NULL)),
  CHECK((status='running')=(lease_token IS NOT NULL)),
  CHECK((status='running')=(lease_until IS NOT NULL))
);
CREATE INDEX webhook_due ON webhook_deliveries(dispatch_at,id) WHERE status IN ('queued','running');
CREATE INDEX webhook_history ON webhook_deliveries(webhook_id,id DESC);
CREATE INDEX webhook_cleanup ON webhook_deliveries(updated_at,id) WHERE status IN ('delivered','cancelled');
CREATE INDEX webhook_test_rate ON audit_logs(actor_id,created_at) WHERE action='webhook.test';
