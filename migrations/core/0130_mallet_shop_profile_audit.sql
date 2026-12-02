-- Shop-profile audit belongs to the installation, like the profile itself.
DROP TRIGGER mallet_auth_audit;
CREATE TRIGGER mallet_auth_audit AFTER INSERT ON oa_auth_audit
WHEN NEW.action NOT IN ('mallet:shop-profile.seeded', 'mallet:shop-profile.updated') BEGIN
 INSERT INTO mallet_records(kind,id,revision,value)
 VALUES('audit','auth:'||NEW.id,1,json_object('id','auth:'||NEW.id,'version',1,
  'action','auth.'||NEW.action,'at',strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_at / 1000.0,'unixepoch'),
  'actor',json_object('id',NEW.actor_id,'name',COALESCE((SELECT display_name FROM oa_operators WHERE id=NEW.actor_id),'Former operator'),'role',COALESCE((SELECT role FROM oa_operators WHERE id=NEW.actor_id),'system')),
  'policy','native-auth-v1','changes',json('[]'),'evidence',json_array('auth:'||NEW.id)));
END;

-- Remove the copies made by the old trigger. The original audit entries stay in oa_auth_audit.
DELETE FROM mallet_records WHERE kind='audit'
 AND json_extract(value,'$.action') IN ('auth.mallet:shop-profile.seeded', 'auth.mallet:shop-profile.updated')
 AND id IN (
  SELECT 'auth:'||id FROM oa_auth_audit
  WHERE action IN ('mallet:shop-profile.seeded', 'mallet:shop-profile.updated')
 );
