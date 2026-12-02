import type { D1Database, D1ImportContext, D1Sql } from '../../modules/import-kit/src/d1/index.ts'
import { assetTargets, customerTargets } from './targets.ts'
import { repairshopr, tekmetric } from './sources.ts'
import { reject, type ImportActor, type ImportAuthority } from './types.ts'

export const { destination, namespace, mappingVersion } = repairshopr
// Custody survives archive restore, where operator IDs are deliberately replaced.
export const principalId = 'role:owner'

export function importPredicate(actor: ImportActor, authority: ImportAuthority): D1Sql {
  if (!actor?.id || !['owner', 'admin'].includes(actor.role))
    reject('FORBIDDEN', 'An active owner or admin must perform this import action.', 403)
  if (!authority || typeof authority.sql !== 'string' || !authority.sql.trim() || !Array.isArray(authority.params))
    reject('IMPORT_AUTHORITY', 'A current-session authorization predicate is required.', 403)
  return {
    sql: `(${authority.sql}) AND EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND role=? AND role IN ('owner','admin') AND status='active')`,
    params: [...authority.params, actor.id, actor.role],
  }
}

export function importContext(db: D1Database, actor: ImportActor, authority: ImportAuthority, source?: 'tekmetric'): D1ImportContext {
  importPredicate(actor, authority)
  // The context exists only within each D1 transaction; concurrent imports cannot borrow an actor.
  const database=new Proxy(db,{get(target,key){
    if(key==='batch')return async(statements:any[])=>{
      const values=await target.batch([target.prepare('INSERT INTO mallet_import_audit_context(singleton,actor) VALUES(1,?)').bind(JSON.stringify({id:actor.id,name:actor.name,role:actor.role})),...statements,target.prepare('DELETE FROM mallet_import_audit_context')])
      return values.slice(1,-1)
    }
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value
  }})
  const binding = source === 'tekmetric' ? tekmetric : repairshopr
  return {
    destination: binding.destination, namespace: binding.namespace, mappingVersion: binding.mappingVersion,
    // Each invocation publishes one bounded batch. Applying the same review resumes.
    batchSize: 10, maxBatches: 1,
    storage: { database, targets: source === 'tekmetric' ? customerTargets : assetTargets },
    authorization: { principalId, predicate: () => importPredicate(actor, authority) },
  }
}

export async function authorize(db: D1Database, actor: ImportActor, authority: ImportAuthority) {
  const predicate = importPredicate(actor, authority)
  const row = await db.prepare(`SELECT CASE WHEN (${predicate.sql}) THEN 1 ELSE 0 END AS allowed`)
    .bind(...predicate.params!).first<{ allowed: number }>()
  if (row?.allowed !== 1) reject('FORBIDDEN', 'The current session cannot perform this import action.', 403)
}
