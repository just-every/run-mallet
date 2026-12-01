CREATE TABLE mallet_tekmetric_sources (
  digest TEXT PRIMARY KEY NOT NULL,
  order_ids TEXT NOT NULL CHECK(json_valid(order_ids) AND json_type(order_ids)='array'),
  original TEXT,
  withdrawn_at TEXT,
  CHECK((original IS NULL) = (withdrawn_at IS NOT NULL))
);
