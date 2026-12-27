CREATE TABLE domains (id TEXT PRIMARY KEY, hostname TEXT NOT NULL UNIQUE, active INTEGER NOT NULL CHECK(active IN (0,1)));
CREATE TABLE links (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0),
  status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'deleted')),
  destination_url TEXT NOT NULL, starts_at INTEGER, expires_at INTEGER,
  CHECK(starts_at IS NULL OR expires_at IS NULL OR starts_at < expires_at)
);
CREATE TABLE public_urls (
  id TEXT PRIMARY KEY, link_id TEXT NOT NULL REFERENCES links(id),
  domain_id TEXT NOT NULL REFERENCES domains(id),
  normalized_slug TEXT NOT NULL COLLATE BINARY,
  is_primary INTEGER NOT NULL CHECK(is_primary IN (0,1)),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), deleted_at INTEGER,
  UNIQUE(domain_id, normalized_slug)
);
CREATE UNIQUE INDEX primary_per_link ON public_urls(link_id) WHERE is_primary = 1;
CREATE TABLE link_versions (
  link_id TEXT NOT NULL REFERENCES links(id), revision INTEGER NOT NULL, status TEXT NOT NULL,
  PRIMARY KEY (link_id, revision)
);
CREATE TABLE outbox_events (
  link_id TEXT NOT NULL REFERENCES links(id), revision INTEGER NOT NULL, event_type TEXT NOT NULL,
  PRIMARY KEY (link_id, revision)
);
CREATE TABLE link_usage_limits (
  link_id TEXT PRIMARY KEY REFERENCES links(id), max_count INTEGER NOT NULL CHECK(max_count > 0),
  used_count INTEGER NOT NULL CHECK(used_count >= 0)
);
CREATE TRIGGER record_transition AFTER UPDATE OF revision ON links
WHEN NEW.revision <> OLD.revision
BEGIN
  INSERT INTO link_versions VALUES (NEW.id, NEW.revision, NEW.status);
  INSERT INTO outbox_events VALUES (NEW.id, NEW.revision, 'change');
END;
