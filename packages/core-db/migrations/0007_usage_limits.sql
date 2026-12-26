-- Absence means unlimited. Consumption belongs to the link, never to a particular URL.
CREATE TABLE link_usage_limits (
  link_id TEXT PRIMARY KEY NOT NULL REFERENCES links(id) ON DELETE RESTRICT,
  max_count INTEGER NOT NULL CHECK(typeof(max_count)='integer' AND max_count BETWEEN 1 AND 9007199254740991),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK(typeof(used_count)='integer' AND used_count BETWEEN 0 AND 9007199254740991),
  requires_confirmation INTEGER NOT NULL CHECK(requires_confirmation IN (0,1)),
  updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at>=0),
  CHECK(max_count<>1 OR requires_confirmation=1)
);
