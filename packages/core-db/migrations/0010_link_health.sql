-- Only the primary target is supported. Its URL stays in the authorized version snapshot.
CREATE TABLE link_health (
  id TEXT PRIMARY KEY NOT NULL,
  link_id TEXT NOT NULL REFERENCES links(id) ON DELETE RESTRICT,
  target_key TEXT NOT NULL CHECK(target_key='primary'),
  source_revision INTEGER NOT NULL CHECK(source_revision>=1),
  status TEXT NOT NULL CHECK(status IN ('healthy','broken','unconfirmed','timeout')),
  status_code INTEGER CHECK(status_code BETWEEN 100 AND 599),
  consecutive_failures INTEGER NOT NULL CHECK(consecutive_failures>=0),
  alerted INTEGER NOT NULL CHECK(alerted IN (0,1)),
  last_check_id TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  UNIQUE(link_id,target_key),
  FOREIGN KEY(link_id,source_revision) REFERENCES link_versions(link_id,version) ON DELETE RESTRICT
);
CREATE TABLE health_checks (
  id TEXT PRIMARY KEY NOT NULL,
  health_id TEXT NOT NULL REFERENCES link_health(id) ON DELETE RESTRICT,
  job_id TEXT NOT NULL, attempt INTEGER NOT NULL CHECK(attempt>=1),
  source_revision INTEGER NOT NULL CHECK(source_revision>=1),
  result TEXT NOT NULL CHECK(result IN ('healthy','broken','unconfirmed','timeout')),
  status_code INTEGER CHECK(status_code BETWEEN 100 AND 599),
  latency_ms INTEGER CHECK(latency_ms BETWEEN 0 AND 10000),
  checked_at INTEGER NOT NULL, UNIQUE(job_id,attempt)
);
CREATE INDEX health_checks_page ON health_checks(health_id,checked_at DESC,id DESC);
CREATE INDEX health_checks_expiry ON health_checks(checked_at,id);
CREATE UNIQUE INDEX health_active_target ON jobs(json_extract(payload_json,'$.linkId'),json_extract(payload_json,'$.revision'))
  WHERE type='health' AND status IN ('queued','running');
CREATE INDEX health_manual_rate ON audit_logs(actor_id,created_at) WHERE action='health.check';
