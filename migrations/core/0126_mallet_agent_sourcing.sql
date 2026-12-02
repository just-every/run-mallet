ALTER TABLE mallet_agent_keys ADD COLUMN parts_sourcing INTEGER NOT NULL DEFAULT 0 CHECK(parts_sourcing IN (0,1));
