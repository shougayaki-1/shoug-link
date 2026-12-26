-- Analytics D1 only. One isolated redirect dataset per database.
CREATE TABLE analytics_daily (
  date TEXT NOT NULL, link_id TEXT NOT NULL,
  clicks INTEGER NOT NULL CHECK(clicks>0),
  bot_clicks INTEGER NOT NULL CHECK(bot_clicks BETWEEN 0 AND clicks),
  unique_estimate INTEGER CHECK(unique_estimate BETWEEN 0 AND clicks),
  PRIMARY KEY(date,link_id)
) WITHOUT ROWID;

CREATE TABLE analytics_hourly (
  hour INTEGER NOT NULL, link_id TEXT NOT NULL,
  clicks INTEGER NOT NULL CHECK(clicks>0),
  bot_clicks INTEGER NOT NULL CHECK(bot_clicks BETWEEN 0 AND clicks),
  PRIMARY KEY(hour,link_id)
) WITHOUT ROWID;

CREATE TABLE analytics_dimensions (
  date TEXT NOT NULL, dimension TEXT NOT NULL, link_id TEXT NOT NULL, value TEXT NOT NULL,
  clicks INTEGER NOT NULL CHECK(clicks>0),
  PRIMARY KEY(date,dimension,link_id,value)
) WITHOUT ROWID;

CREATE TABLE analytics_rollup_runs (
  id TEXT PRIMARY KEY NOT NULL,
  period_start INTEGER NOT NULL, period_end INTEGER NOT NULL CHECK(period_end>period_start),
  status TEXT NOT NULL CHECK(status IN ('complete','partial','missing')),
  started_at INTEGER NOT NULL, completed_at INTEGER
);

CREATE TABLE analytics_quality (
  date TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('complete','partial','missing')),
  sampling_detected INTEGER CHECK(sampling_detected IN (0,1)),
  observed_at INTEGER NOT NULL, run_id TEXT NOT NULL REFERENCES analytics_rollup_runs(id)
);

CREATE TABLE analytics_checkpoints (
  dataset TEXT PRIMARY KEY NOT NULL, last_completed_at INTEGER NOT NULL
);
