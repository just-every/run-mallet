CREATE INDEX mallet_tekmetric_vehicle_history ON mallet_records(
  json_extract(value,'$.assetId'), julianday(json_extract(value,'$.postedDate')) DESC, id DESC
) WHERE kind='tekmetricOrder';

CREATE INDEX mallet_tekmetric_posted_history ON mallet_records(
  julianday(json_extract(value,'$.postedDate')) DESC, id DESC
) WHERE kind='tekmetricOrder';

CREATE INDEX mallet_tekmetric_match_vin ON mallet_records(upper(trim(json_extract(value,'$.identifier'))))
WHERE kind='asset' AND coalesce(json_extract(value,'$.assetType'),'vehicle')='vehicle'
  AND json_extract(value,'$.privacyErasedAt') IS NULL;

-- Both one-at-a-time asset erasure and RepairShopr undo remove native assets.
CREATE TRIGGER mallet_tekmetric_keep_vehicle BEFORE DELETE ON mallet_records
WHEN OLD.kind='asset' AND EXISTS(
  SELECT 1 FROM mallet_records WHERE kind='tekmetricOrder' AND json_extract(value,'$.assetId')=OLD.id
) BEGIN
  SELECT RAISE(ABORT,'TEKMETRIC_ASSET_IN_USE');
END;
