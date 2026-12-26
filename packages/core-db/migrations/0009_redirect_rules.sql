CREATE TABLE redirect_rules (
  id TEXT PRIMARY KEY NOT NULL,
  link_id TEXT NOT NULL REFERENCES links(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 96),
  priority INTEGER NOT NULL CHECK(priority BETWEEN 0 AND 11),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  conditions_json TEXT NOT NULL CHECK(json_valid(conditions_json)),
  destination_url TEXT NOT NULL CHECK(length(destination_url) BETWEEN 1 AND 4096),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(link_id,priority)
);
