import type {Bindings} from '../../auth.server'
import type {Actor,Authority} from '../auth'
import {fail,rows,type Row} from '../model'
import {assetTargets,customerTargets} from '../imports/targets'
import {tekmetric,tekmetricCustomers,tekmetricVehicles} from '../imports/sources'
import {tekmetricAccountId, tekmetricVehicleId} from '../imports/tekmetric-register'
import {numericId, record} from '../imports/tekmetric-page'
import {importContext,destination} from '../imports/context'
import {followupContainsCustomer,mitchellBinding} from '../imports/mitchell1'
import {journal} from '../imports/service'
import {portabilityCheckpoint} from '../imports/portability'
import {retireD1ImportCustody,type D1TargetAdapter} from '../../modules/import-kit/src/d1/index.ts'
import {targetIdentity} from '../../modules/import-kit/src/d1/erasure-index'
import {snapshotGuards,sqlGuard,write,type CustomerScope,type Snapshot} from './store'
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

async function* retainedJournals(env:Bindings,actor:Actor,authority:Authority){
 const jobs=await env.DB.prepare('SELECT id FROM ik_jobs WHERE destination=? ORDER BY id').bind(destination).all<{id:string}>()
 for(const job of jobs.results)yield await journal(env.DB,actor,job.id,authority)
}

export async function importJournals(env:Bindings,actor:Actor,authority:Authority,assetIds:Set<string>){
 const result=[]
 for await(const value of retainedJournals(env,actor,authority)){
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

// Rejected rows still occur in exact originals, even when they have no plan entry.
function registerOriginal(bytes:Uint8Array,name:string,entity:'customers'|'vehicles',accountIds:Set<string>,assetId?:string) {
 if(name!==`tekmetric-${entity}.json`)return false
 const page=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
 return page.content.some((row:unknown)=>{
  if(!record(row)||!numericId(row.shopId))return false
  const customer=entity==='customers'?row.id:row.customerId
  return numericId(customer)&&accountIds.has(tekmetricAccountId(row.shopId,customer)) ||
    entity==='vehicles'&&numericId(row.id)&&tekmetricVehicleId(row.shopId,row.id)===assetId
 })
}

export async function retireProfile(env:Bindings,actor:Actor,authority:Authority,grant:Sql,snap:Snapshot,asset:Row,next:Row,queries:Sql[]){
 const context=importContext(env.DB,actor,authority)
 const customerIdentities=new Set<string>(),customerIds=new Set<string>(),mitchellCustomerIds=new Set<string>()
 const otherVehicles=new Map<string,Set<string>>()
 const jobs:string[][]=[]
 for await(const value of retainedJournals(env,actor,authority)){
  jobs.push([value.job.id,value.job.fingerprint,value.job.state])
  for(const link of value.links){
   if(link.targetId===asset.id){
    customerIdentities.add(link.customerSourceIdentity)
    if(value.plan.namespace===context.namespace)customerIds.add(link.customerSourceId)
    if(value.plan.namespace===mitchellBinding.namespace)mitchellCustomerIds.add(link.customerSourceId)
   }else if(!['undone','rolled_back'].includes(value.job.state)){
    const ids=otherVehicles.get(link.customerSourceIdentity)??new Set<string>()
    ids.add(link.targetId)
    otherVehicles.set(link.customerSourceIdentity,ids)
   }
  }
 }
 context.authorization.predicate=()=>grant
 context.storage.targets=profiles
 context.originalErasurePolicy='withdraw-affected-artifacts'
 const accountAssets=new Set((snap.state.records.asset??[]).filter(a=>a.customerAccountId===asset.customerAccountId).map(a=>a.id))
 if([...customerIdentities].some(identity=>[...otherVehicles.get(identity)??[]].some(id=>!accountAssets.has(id))))
  fail('IMPORT_CUSTOMER_SCOPE','Link every imported vehicle for this source customer to the same account before personal erasure. Media-only erasure remains available.')
 const checkpoint=await portabilityCheckpoint(env.DB)
 const observedJobs=JSON.stringify(jobs)
 return retireD1ImportCustody({target:{kind:'asset',id:asset.id},related:{
  source:record=>record.namespace===context.namespace&&record.kind==='customer'&&customerIds.has(record.sourceId),
  original:(bytes,artifact)=>registerOriginal(bytes,artifact.name,'vehicles',new Set([asset.customerAccountId]),asset.id) ||
    mitchellCustomerIds.size>0&&followupContainsCustomer(bytes,artifact.name,mitchellCustomerIds),
 }},[
  sqlGuard(grant),assertion('EXISTS(SELECT 1 FROM mallet_meta WHERE id=1 AND version=?)',[snap.state.version]),assertion('EXISTS(SELECT 1 FROM mallet_retention_clock WHERE id=1 AND version=?)',[snap.mediaVersion]),
  assertion(`(SELECT count(*) FROM ik_jobs WHERE destination=?)=json_array_length(?)
   AND NOT EXISTS(SELECT 1 FROM json_each(?) observed WHERE NOT EXISTS(
    SELECT 1 FROM ik_jobs WHERE destination=? AND id=json_extract(observed.value,'$[0]')
     AND fingerprint=json_extract(observed.value,'$[1]') AND state=json_extract(observed.value,'$[2]')))`,
   [destination,observedJobs,observedJobs,destination]),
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
 if(results.length){
  const targets=results.map(row=>targetIdentity(tekmetric.destination,row.kind,row.id))
  const shared=await env.DB.prepare(`SELECT 1 FROM ik_d1_plan_index p JOIN ik_jobs j ON j.id=p.job_id
   WHERE j.destination=? AND j.namespace=? AND j.mapping_version='tekmetric-api-customers-v1'
    AND p.target_identity IN (SELECT value FROM json_each(?)) LIMIT 1`)
   .bind(tekmetric.destination,tekmetricCustomers.namespace,JSON.stringify(targets)).first()
  if(shared)fail('TEKMETRIC_LEGACY_CUSTODY','This pre-release Tekmetric job shares one source record between an account and its contact. Its journal needs migration before personal erasure.')
 }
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
 const accountId=target.kind==='customerAccount'?target.id:target.id.replace(/^tm-contact-/,'tm-account-')
 const apiJobs=accountId.startsWith('tm-account-')&&await env.DB.prepare(
  'SELECT 1 FROM ik_jobs WHERE destination=? AND namespace=? LIMIT 1').bind(tekmetric.destination,tekmetricCustomers.namespace).first()
 const ids=new Set([accountId])
 const related=apiJobs?{
  original:(bytes:Uint8Array,artifact:{name:string})=>registerOriginal(bytes,artifact.name,'customers',ids),
 }:undefined
 return retireD1ImportCustody({target,related},[
  sqlGuard(grant),
  assertion('EXISTS(SELECT 1 FROM mallet_meta WHERE id=1 AND version=?)',[snap.state.version]),
  assertion('EXISTS(SELECT 1 FROM mallet_retention_clock WHERE id=1 AND version=?)',[snap.mediaVersion]),
  {sql:'DELETE FROM mallet_import_revisions WHERE kind=? AND id=?',params:[target.kind,target.id]},
  write(target.kind,next),write('retentionReceipt',receipt),{sql:'DELETE FROM mallet_assert'},
 ],context,await portabilityCheckpoint(env.DB))
}

// A rejected vehicle may exist only in a shared page. Withdraw that original in
// the transaction that erases the account, even when it owns no native vehicles.
export async function finishVehicleCustody(env:Bindings,actor:Actor,authority:Authority,grant:Sql,
 snap:Snapshot,scope:CustomerScope,queries:Sql[],checkpoint:Sql[]) {
 if(![...scope.accountIds].some(id=>id.startsWith('tm-account-')))return false
 const jobs=await env.DB.prepare('SELECT 1 FROM ik_jobs WHERE destination=? AND namespace=? LIMIT 1')
  .bind(tekmetricVehicles.destination,tekmetricVehicles.namespace).first()
 if(!jobs)return false
 const context=importContext(env.DB,actor,authority)
 context.authorization.predicate=()=>grant
 // The account profile is the native target cleared by personalCleanup. Other
 // targets participating in the journal retain their usual vehicle guards.
 context.storage.targets={...assetTargets,
  async read(db,destination,kind,id){
   if(kind!=='customerAccount')return assetTargets.read(db,destination,kind,id)
   return customerTargets.read(db,tekmetric.destination,kind,id)
  },
  matches(row,destination,kind,id){
   if(kind!=='customerAccount')return assetTargets.matches(row,destination,kind,id)
   if(row)return customerTargets.matches(row,tekmetric.destination,kind,id)
   return {sql:`EXISTS(SELECT 1 FROM mallet_records WHERE kind='customerAccount' AND id=?
    AND json_extract(value,'$.privacyErasedAt') IS NOT NULL AND json_extract(value,'$.name')='Erased customer')`,params:[id]}
  },
 }
 await retireD1ImportCustody({target:{kind:'customerAccount',id:scope.customerId},related:{
  original:(bytes,artifact)=>registerOriginal(bytes,artifact.name,'vehicles',scope.accountIds),
  source:row=>row.namespace===tekmetricVehicles.namespace&&record(row.payload)&&numericId(row.payload.shopId)&&
   numericId(row.payload.customerId)&&scope.accountIds.has(tekmetricAccountId(row.payload.shopId,row.payload.customerId)),
 }},[sqlGuard(grant),...snapshotGuards(snap),...queries,sqlGuard(grant),{sql:'DELETE FROM mallet_assert'}],context,checkpoint)
 return true
}
