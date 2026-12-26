-- No link_usage_limits row still means unlimited. Keep past grants when an
-- owner removes the restriction so reapplying it cannot silently reset usage.
ALTER TABLE links ADD COLUMN retained_usage_count INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(retained_usage_count)='integer' AND retained_usage_count BETWEEN 0 AND 9007199254740991);
