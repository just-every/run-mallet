import type {Bindings} from '../../auth.server'
import type {Actor,Authority} from '../auth'
import {fail,rows,type Row} from '../model'
import {assetTargets,customerTargets} from '../imports/targets'
import {tekmetric} from '../imports/sources'
import {importContext,destination} from '../imports/context'
import {journal} from '../imports/service'
import {portabilityCheckpoint} from '../imports/portability'
import {retireD1ImportCustody,type D1TargetAdapter} from '../../modules/import-kit/src/d1/index.ts'
import {targetIdentity} from '../../modules/import-kit/src/d1/erasure-index'
import {sqlGuard,write,type CustomerScope,type Snapshot} from './store'
import {assertion} from '../media/storage'
import type {Sql} from '../media/types'

/** Kit's target here is the imported *personal profile*, embedded in an asset.
 * The operational stub remains for repair/financial references. Once personal
 * erasure commits, that profile is absent from this adapter and has no revision
 * marker. Kit's erased-target journal prevents future apply/undo resurrection. */
const profiles:D1TargetAdapter={...assetTargets,
 async read(db,target,kind,id){const row=await assetTargets.read(db,target,kind,id);return row&&(row.value as any).privacyErasedAt?undefined:row},
 matches(row,target,kind,id){
  if(row)return assetTargets.matches(row,target,kind,id)
  return {sql:`NOT EXISTS(SELECT 1 FROM mallet_import_revisions WHERE kind='asset' AND id=?) AND NOT EXISTS(SELECT 1 FROM mallet_records WHERE kind='asset' AND id=? AND (json_extract(value,'$.privacyErasedAt') IS NULL OR json_extract(value,'$.customerEmail')<>'' OR json_extract(value,'$.customerName')<>'Erased customer'))`,params:[id,id]}
 }
}

export async function importJournals(env:Bindings,actor:Actor,authority:Authority,assetIds:Set<string>){
 const jobs=await env.DB.prepare('SELECT id FROM ik_jobs WHERE destination=? ORDER BY id').bind(destination).all<{id:string}>(),result=[]
 for(const job of jobs.results){
  const value=await journal(env.DB,actor,job.id,authority)
  if(value.plan.entries.some(entry=>entry.effects.some(effect=>effect.targetKind==='asset'&&assetIds.has(effect.targetId))))result.push(value)
 }
 return result
}

export async function customerCsvRows(env:Bindings,actor:Actor,authority:Authority,accountIds:Set<string>){
 // The installation's exact CSV can contain unrelated customer rows.
 const targets=[...accountIds].map(id=>targetIdentity(tekmetric.destination,'customerAccount',id))
 const owners=await env.DB.prepare(`SELECT DISTINCT p.job_id FROM ik_d1_plan_index p
  JOIN ik_jobs j ON j.id=p.job_id
  WHERE j.destination=? AND p.target_identity IN (SELECT value FROM json_each(?))
  ORDER BY p.job_id`).bind(tekmetric.destination,JSON.stringify(targets)).all<{job_id:string}>()
 const result=[]
 for(const row of owners.results){
  const {job,plan}=await journal(env.DB,actor,row.job_id,authority)
  const records=plan.entries
   .filter(entry=>entry.effects.some(effect=>effect.targetKind==='customerAccount'&&accountIds.has(effect.targetId)))
   .map(entry=>entry.source)
  if(records.length)result.push({jobId:job.id,source:tekmetric.source,records})
 }
 return result
}

export async function retireProfile(env:Bindings,actor:Actor,authority:Authority,grant:Sql,snap:Snapshot,asset:Row,next:Row,queries:Sql[]){
 const originals=await importJournals(env,actor,authority,new Set([asset.id])),customerIds=new Set(originals.flatMap(j=>j.links.filter(l=>l.targetId===asset.id).map(l=>l.customerSourceId)))
 const context=importContext(env.DB,actor,authority)
 context.authorization.predicate=()=>grant
 context.storage.targets=profiles
 context.originalErasurePolicy='withdraw-affected-artifacts'
 if(customerIds.size&&originals.some(j=>j.links.some(l=>customerIds.has(l.customerSourceId)&&l.targetId!==asset.id&&!((snap.state.records.asset??[]).some(a=>a.id===l.targetId&&a.customerAccountId===asset.customerAccountId)))))
  fail('IMPORT_CUSTOMER_SCOPE','Link every imported vehicle for this source customer to the same account before personal erasure. Media-only erasure remains available.')
 const checkpoint=await portabilityCheckpoint(env.DB)
 return retireD1ImportCustody({target:{kind:'asset',id:asset.id},related:{
  source:record=>record.namespace===context.namespace&&record.kind==='customer'&&customerIds.has(record.sourceId),
 }},[
  sqlGuard(grant),assertion('EXISTS(SELECT 1 FROM mallet_meta WHERE id=1 AND version=?)',[snap.state.version]),assertion('EXISTS(SELECT 1 FROM mallet_retention_clock WHERE id=1 AND version=?)',[snap.mediaVersion]),
  {sql:"DELETE FROM mallet_import_revisions WHERE kind='asset' AND id=?",params:[asset.id]},
  {sql:"UPDATE mallet_records SET value=?,revision=? WHERE kind='asset' AND id=?",params:[JSON.stringify(next),next.version,asset.id]},...queries,{sql:'DELETE FROM mallet_assert'}
 ],context,checkpoint)
}

export type CustomerImportTarget={kind:'contact'|'customerAccount';id:string}

export async function customerImportTargets(env:Bindings,snap:Snapshot,scope:CustomerScope){
 const otherAccounts=rows(snap.state,'customerAccount').filter(account=>!scope.accountIds.has(account.id))
 const contacts=new Set(scope.contactIds)
 // A later edit can detach the original contact. Its linked source row and
 // native profile still belong to this import, even after the account marker
 // was removed by a partially completed erasure.
 for(const id of scope.accountIds)if(/^tm-account-[0-9a-f]{32}$/.test(id))contacts.add(id.replace('tm-account-','tm-contact-'))
 const eligibleContacts=[...contacts].filter(id=>!otherAccounts.some(account=>account.contactIds?.includes(id)))
 const {results}=await env.DB.prepare(`SELECT kind,id FROM mallet_import_revisions
  WHERE (kind='contact' AND id IN (SELECT value FROM json_each(?)))
     OR (kind='customerAccount' AND id IN (SELECT value FROM json_each(?)))
  ORDER BY kind,id`).bind(JSON.stringify(eligibleContacts),JSON.stringify([...scope.accountIds])).all<CustomerImportTarget>()
 return results
}

export async function retireCustomerImport(env:Bindings,actor:Actor,authority:Authority,grant:Sql,snap:Snapshot,target:CustomerImportTarget,next:Row,receipt:Row){
 const context=importContext(env.DB,actor,authority,tekmetric.source)
 context.authorization.predicate=()=>grant
 context.storage.targets={
  ...customerTargets,
  matches(row,destination,kind,id){
   if(row)return customerTargets.matches(row,destination,kind,id)
   // The operational stub remains for financial and customer relationships.
   return {sql:`NOT EXISTS(SELECT 1 FROM mallet_import_revisions WHERE kind=? AND id=?)
    AND EXISTS(SELECT 1 FROM mallet_records WHERE kind=? AND id=? AND revision=? AND value=?)`,
    params:[kind,id,kind,id,next.version,JSON.stringify(next)]}
  },
 }
 return retireD1ImportCustody({target},[
  sqlGuard(grant),
  assertion('EXISTS(SELECT 1 FROM mallet_meta WHERE id=1 AND version=?)',[snap.state.version]),
  assertion('EXISTS(SELECT 1 FROM mallet_retention_clock WHERE id=1 AND version=?)',[snap.mediaVersion]),
  {sql:'DELETE FROM mallet_import_revisions WHERE kind=? AND id=?',params:[target.kind,target.id]},
  write(target.kind,next),write('retentionReceipt',receipt),{sql:'DELETE FROM mallet_assert'},
 ],context,await portabilityCheckpoint(env.DB))
}
