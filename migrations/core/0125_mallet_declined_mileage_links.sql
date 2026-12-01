-- Local bearer authority. Replies are stored in mallet_records without credentials.
CREATE TABLE mallet_declined_mileage_links (
  declined_work_id TEXT PRIMARY KEY NOT NULL,
  id TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  asset_id TEXT NOT NULL,
  account_id TEXT,
  ownership_version INTEGER NOT NULL,
  expires_at TEXT NOT NULL
);
