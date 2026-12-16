-- Dashboard reads (2026-12-16). The summary tiles and the Pages report scan every page view in the chosen date range.
-- With only idx_visitor_events_created_at, SQLite walks every event in the range (downloads and clicks too) and then
-- reads each full row. This covering index holds every column those queries touch, so a scan reads only page views
-- in the range and never the wide rows. Additive and safe to apply at any moment; the Worker works without it.
-- Cost: one row written per existing event, once, and one extra index row per new event.
CREATE INDEX IF NOT EXISTS idx_visitor_events_type_created_cover
  ON visitor_events(event_type, created_at, session_id, visitor_id, page_path);
