-- Direct counters only. UTC day matches the provider's free daily reset.
-- Independent of the JST dates shown in the owner's report.
CREATE TABLE analytics_direct_budget (
  utc_day INTEGER PRIMARY KEY,
  accepted INTEGER NOT NULL CHECK(accepted BETWEEN 1 AND 1000),
  capped_hour INTEGER,
  CHECK ((accepted<1000 AND capped_hour IS NULL) OR (accepted=1000 AND capped_hour IS NOT NULL))
);
