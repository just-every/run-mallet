import type {Bindings} from '../../auth.server'
import type {Actor,Authority} from '../auth'
import {fail,type Row} from '../model'
import {assetTargets} from '../imports/targets'
import {importContext,destination} from '../imports/context'
import {followupContainsCustomer,mitchellBinding} from '../imports/mitchell1'
import {journal} from '../imports/service'
import {portabilityCheckpoint} from '../imports/portability'
import {retireD1ImportCustody,type D1TargetAdapter} from '../../modules/import-kit/src/d1/index.ts'
import {sqlGuard,type Snapshot} from './store'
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
 for await(const value of retainedJournals(env,actor,authority))if(value.links.some(l=>assetIds.has(l.targetId)))result.push(value)
 return result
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
  ...(mitchellCustomerIds.size?{original:(bytes,artifact)=>followupContainsCustomer(bytes,artifact.name,mitchellCustomerIds)}:{}),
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
