-- Daily meter for the public visitor beacons (owner order 2026-12-04).
-- One row per UTC day and kind. 'beacon' counts rows written reserved by /track/pageview and /track/event against the daily
-- budget (BEACON_DAILY_ROWS_WRITTEN, default 12000); 'beacon-alert' counts visitor-return alert emails (default 50 a day).
-- WITHOUT ROWID: an update touches one row and no extra index entry, so a metered beacon costs one extra row written.
-- Apply BEFORE deploying the Worker version that reads it:
--   wrangler d1 execute dolphin-submissions --remote --file=schema-usage-meter-v1.sql
CREATE TABLE IF NOT EXISTS usage_meter (
  day           TEXT    NOT NULL,
  kind          TEXT    NOT NULL,
  rows_written  INTEGER NOT NULL DEFAULT 0,
  requests      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
) WITHOUT ROWID;
