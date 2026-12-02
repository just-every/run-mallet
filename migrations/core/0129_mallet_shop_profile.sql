-- The public storefront belongs to this installation, independently of workshop backups.
CREATE TABLE mallet_shop_profile (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision INTEGER NOT NULL CHECK (revision > 0),
  value TEXT NOT NULL CHECK (json_valid(value)),
  change_id TEXT NOT NULL
);
