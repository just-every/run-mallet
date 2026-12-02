import type {Bindings} from '../../auth.server'
import type {Actor,Authority} from '../auth'
import {rows,text} from '../model'
import {serviceRecipient} from '../mileage'
import {commit,customerScope,write,type Snapshot} from './store'
import {mediaInventory} from './plans'
import {customerCsvRows,importJournals} from './import-custody'
import {customerJobHistory} from './job-history'
import type {CloseSource} from '../reports/daily-close-sources'
import {tekmetricSources} from './tekmetric'
import {agreementRecordKinds} from '../service-agreements'
import type {Sql} from '../media/types'
import {redactDeclinedOutreachLinks} from '../outreach-links.mjs'

export async function customerExport(env:Bindings,actor:Actor,authority:Authority,grant:Sql,snap:Snapshot,input:any){
 const scope=customerScope(snap.state,text(input.customerId,'customerId')),media=await mediaInventory(env,scope),imports=[...await importJournals(env,actor,authority,scope.assetIds),...await customerCsvRows(env,actor,authority,scope.accountIds)]
 const owned=new Set([...scope.accountIds,...scope.contactIds,...scope.assetIds,...scope.jobIds])
 const addresses=new Set(scope.assets.map(serviceRecipient).filter(Boolean))
 const records:Record<string,any[]>={}
 const agreementSubjects=new Set(agreementRecordKinds.flatMap(kind=>
  rows(snap.state,kind).filter(row=>scope.accountIds.has(row.accountId)).map(row=>row.id)))
 // Follow explicit ownership references only. A price template used by this
 // customer is shop configuration, not an owned record.
 for(let pass=0;pass<3;pass++)for(const [kind,values]of Object.entries(snap.state.records))for(const row of values){
  if(kind==='outreach'&&row.kind==='service'){
   const permission=row.permission
   const belongs=permission?.accountId?scope.accountIds.has(permission.accountId):scope.assets.some(a=>a.id===row.assetId&&a.customerName===permission?.customerName&&serviceRecipient(a)===permission?.to)
   if(belongs&&!(records.outreach??=[]).some(r=>r.id===row.id))records.outreach.push(row)
   if(belongs)owned.add(row.id)
   continue
  }
  const agreementRecord=agreementRecordKinds.includes(kind)
  const agreementEvent=kind==='event'&&typeof row.kind==='string'&&row.kind.startsWith('agreement.')
  const belongs=agreementRecord?agreementSubjects.has(row.id):agreementEvent?agreementSubjects.has(row.subjectId):
   owned.has(row.id)||['customerId','accountId','assetId','jobId','invoiceId','estimateId','subjectId','declinedWorkId','declinedConsentId','reportId','intakeId','linkId','refundId','creditNoteId'].some(k=>owned.has(row[k]))
  if(belongs){owned.add(row.id);(records[kind]??=[]);if(!records[kind].some(r=>r.id===row.id))records[kind].push(row)}
 }
 if(records.outreach)records.outreach=records.outreach.map(row=>row.kind==='declined'&&typeof row.content==='string'?{...row,content:redactDeclinedOutreachLinks(row.content)}:row)
 const relatedCloseSource=(source:CloseSource)=>[source.recordId,source.accountId,source.jobId,source.invoiceId]
  .some(id=>id!==undefined&&owned.has(id))
 for(const {sources,totals:_shopTotals,...close} of rows(snap.state,'dailyClose')){
  const related=sources.filter(relatedCloseSource)
  if(related.length)(records.dailyClose??=[]).push({...close,sources:related})
 }
 for(const correction of rows(snap.state,'dailyCloseCorrection')){
  if(relatedCloseSource(correction.source))(records.dailyCloseCorrection??=[]).push(correction)
 }
 const repairHistory=await env.DB.prepare(`SELECT value FROM mallet_records WHERE kind='tekmetricOrder'
  AND json_extract(value,'$.assetId') IN (SELECT value FROM json_each(?)) ORDER BY id`)
  .bind(JSON.stringify([...scope.assetIds])).all<{value:string}>()
 if(repairHistory.results.length)records.tekmetricOrder=repairHistory.results.map(row=>JSON.parse(row.value))
 const source=tekmetricSources(scope,true)
 const tekmetricOriginals=(await env.DB.prepare(source.sql).bind(...source.params).all<{digest:string;original:string|null;withdrawn_at:string|null}>()).results
 if(records.asset)records.asset=records.asset.map(asset=>{
  if(!asset.serviceOptOuts)return asset
  const serviceOptOuts=asset.serviceOptOuts.filter((r:any)=>r.accountId?scope.accountIds.has(r.accountId):addresses.has(r.to))
  return {...asset,serviceOptOuts}
 })
 const uploadIds=JSON.stringify(media.uploads.map(u=>u.id)),chunks=(await env.DB.prepare('SELECT * FROM mallet_media_chunks WHERE upload_id IN (SELECT value FROM json_each(?)) ORDER BY upload_id,ordinal').bind(uploadIds).all()).results
 const background=await customerJobHistory(env.DB,scope.jobIds,new Set((records.invoice??[]).map(i=>i.id)))
 const receipt={id:crypto.randomUUID(),version:1,action:'customer.export',customerId:scope.customerId,at:new Date().toISOString(),by:actor,counts:{records:Object.values(records).reduce((n,r)=>n+r.length,0),findings:media.findings.length,uploads:media.uploads.length,chunks:chunks.length,importJournals:imports.length,jobs:background.jobs.length,jobRecoveries:background.recoveries.length}}
 await commit(env,grant,[write('retentionReceipt',receipt)],snap)
 return {format:'mallet-customer-export-v1',customerId:scope.customerId,records,media:{...media,chunks},imports,tekmetricOriginals,background,receipt,notice:'Private owner export. Import originals are exact shared source artifacts and may also contain other customers. Review before giving any copy to a customer. Credentials, sessions and temporary unlock material are excluded. Declined-work booking and withdrawal links are redacted. This customer data package is separate from the installation restore archive.'}
}
