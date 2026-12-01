CREATE TABLE mallet_invoice_balance_links (
  invoice_id TEXT PRIMARY KEY NOT NULL,
  invoice_revision INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  instructions TEXT NOT NULL
);
