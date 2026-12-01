DROP TRIGGER mallet_import_revision_delete;
CREATE TABLE mallet_import_revisions_next (
 kind TEXT NOT NULL CHECK(kind IN ('asset','contact','customerAccount')), id TEXT NOT NULL,
 import_revision TEXT NOT NULL, native_revision INTEGER NOT NULL,
 PRIMARY KEY(kind,id), FOREIGN KEY(kind,id) REFERENCES mallet_records(kind,id) ON DELETE CASCADE
);
INSERT INTO mallet_import_revisions_next SELECT * FROM mallet_import_revisions;
DROP TABLE mallet_import_revisions;
ALTER TABLE mallet_import_revisions_next RENAME TO mallet_import_revisions;
CREATE TRIGGER mallet_import_revision_delete AFTER DELETE ON mallet_records
BEGIN DELETE FROM mallet_import_revisions WHERE kind=OLD.kind AND id=OLD.id; END;
