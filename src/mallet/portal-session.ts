import {invoiceBalance} from './payments'
import type {Bindings} from '../auth.server'
import {digest} from './auth'
import {flowStage} from './flow'
import {rows,type Row,type State} from './model'
import {currentPromise} from './promises'
import {shopTimeZone} from './promise-zone'
import {tekmetricAccountId} from './imports/tekmetric-register'
export const portalToken=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
export const portalCookieName=(request:Request)=>{const u=new URL(request.url);return ['localhost','127.0.0.1','[::1]'].includes(u.hostname)?'mallet_portal_'+(u.port||(u.protocol==='https:'?'443':'80')):'mallet_portal'}
export const portalCookie=(request:Request)=>{const name=portalCookieName(request)+'=',entries=(request.headers.get('cookie')??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(name));return entries.length===1?entries[0].slice(name.length):''}
// Recheck current membership, contact revision and account payer epoch on every read and token exchange.
export const currentPortal=`EXISTS(SELECT 1 FROM mallet_records a JOIN mallet_records c ON c.kind='contact' AND c.id=t.contact_id WHERE a.kind='customerAccount' AND a.id=t.account_id AND json_extract(a.value,'$.mergedInto') IS NULL AND coalesce(json_extract(a.value,'$.payerRevision'),1)=t.account_revision AND c.revision=t.contact_version AND EXISTS(SELECT 1 FROM json_each(a.value,'$.contactIds') WHERE value=t.contact_id))`
const currentPayer=`${currentPortal} AND EXISTS(SELECT 1 FROM mallet_records a WHERE a.kind='customerAccount' AND a.id=t.account_id AND json_extract(a.value,'$.payerId')=t.contact_id)`
export async function portalRecords(env:Bindings,request:Request){
 const token=portalCookie(request);if(!/^[A-Za-z0-9_-]{43}$/.test(token))return null
 const hash=await digest(token),now=Date.now()
 const auth=await env.DB.prepare(`SELECT t.account_id,t.contact_id FROM mallet_portal_tokens t WHERE t.token_hash=? AND t.kind='session' AND t.used_at IS NULL AND t.expires_at>? AND ${currentPortal}`).bind(hash,now).first<{account_id:string;contact_id:string}>()
 if(!auth)return null
 // The same current-authority condition gates the data query, including a payer change between reads.
 const result=await env.DB.prepare(`SELECT r.kind,r.value FROM mallet_records r WHERE r.kind IN ('customerAccount','invoice','payment','checkReturn','creditNote','refund') AND EXISTS(SELECT 1 FROM mallet_portal_tokens t WHERE t.token_hash=? AND t.kind='session' AND t.used_at IS NULL AND t.expires_at>? AND ${currentPayer})`).bind(hash,now).all<{kind:string;value:string}>()
 const account=result.results.filter(r=>r.kind==='customerAccount').map(r=>JSON.parse(r.value)).find(a=>a.id===auth.account_id)
 if(!account)return {denied:true as const}
 const aliases=result.results.filter(r=>r.kind==='customerAccount').map(r=>JSON.parse(r.value)).filter(a=>a.mergedInto===account.id),ids=new Set([account.id,...aliases.map(a=>a.id)]),payments=result.results.filter(r=>r.kind==='payment').map(r=>JSON.parse(r.value))
 const checkReturns=result.results.filter(r=>r.kind==='checkReturn').map(r=>JSON.parse(r.value))
 const invoices=result.results.filter(r=>r.kind==='invoice').map(r=>JSON.parse(r.value)).filter(i=>ids.has(i.billing?.accountId)&&['approved','exported'].includes(i.status)).map(i=>{
  const creditNotes=result.results.filter(r=>r.kind==='creditNote').map(r=>JSON.parse(r.value)).filter(n=>n.invoiceId===i.id),refunds=result.results.filter(r=>r.kind==='refund').map(r=>JSON.parse(r.value)).filter(r=>r.invoiceId===i.id)
  const balance=invoiceBalance({version:0,records:{payment:payments,checkReturn:checkReturns.filter(r=>r.invoiceId===i.id),creditNote:creditNotes,refund:refunds}},i)
  const tender=balance.payments.map(p=>({amountCents:p.amountCents,method:p.method,at:p.at,verified:p.verified,label:checkReturns.some(r=>r.paymentId===p.id)?'Returned check':p.verified?'Processor-verified captured payment':p.label}))
  return {id:i.id,number:i.number,at:i.preparedAt,vehicle:i.customer.label,identifier:i.customer.identifier,lines:i.lines.map((l:any)=>({description:l.description,quantity:l.quantity,totalCents:l.totalCents})),totalCents:i.totals.totalCents,paidCents:balance.paidCents,outstandingCents:balance.outstandingCents,creditedCents:balance.creditedCents,refundedCents:balance.refundedCents,credits:creditNotes.map(n=>({number:n.number,at:n.at,totalCents:n.totals.totalCents,salesTaxCents:n.totals.salesTaxCents,destination:refunds.find(r=>r.creditNoteId===n.id)?.redirect?.destination??n.destination})),refunds:refunds.map(r=>({amountCents:r.amountCents,method:r.redirect?.method??r.method,status:r.redirect?.status??r.status})),payments:tender}
 })
 return {account:{id:account.id,name:account.name},invoices,balanceCents:invoices.reduce((n,i)=>n+i.outstandingCents,0)}
}

export async function portalRepairRecords(env:Bindings,request:Request){
 const token=portalCookie(request)
 if(!/^[A-Za-z0-9_-]{43}$/.test(token))return null
 // Check the live payer and vehicle link in the same read as the booking snapshot.
 // Merged accounts represent the same customer. Ordinary vehicle transfers do not.
 const payer=`WITH payer AS (
   SELECT t.account_id FROM mallet_portal_tokens t
   WHERE t.token_hash=? AND t.kind='session' AND t.used_at IS NULL AND t.expires_at>? AND ${currentPayer}
  )`
 const args=[await digest(token),Date.now()]
 const [result,imported]=await env.DB.batch<{kind:string;value:string}>([
  env.DB.prepare(`${payer}, account_ids AS (
   SELECT account_id FROM payer
   UNION ALL
   SELECT a.id FROM mallet_records a JOIN payer p ON json_extract(a.value,'$.mergedInto')=p.account_id
   WHERE a.kind='customerAccount'
  ), vehicles AS (
   SELECT id,kind,value FROM mallet_records
   WHERE kind='asset' AND json_extract(value,'$.privacyErasedAt') IS NULL
     AND json_extract(value,'$.customerAccountId') IN (SELECT account_id FROM payer)
  ), visits AS (
   SELECT j.id,j.kind,j.value FROM mallet_records j
   WHERE j.kind='job' AND json_extract(j.value,'$.assetId') IN (SELECT id FROM vehicles)
     AND json_extract(j.value,'$.status') IN ('booked','working','completed','invoiced')
     AND EXISTS(SELECT 1 FROM mallet_records b WHERE b.kind='customerBilling'
       AND json_extract(b.value,'$.jobId')=j.id AND json_extract(b.value,'$.snapshot.accountId') IN (SELECT account_id FROM account_ids))
  )
  SELECT kind,value FROM mallet_records WHERE kind='customerAccount' AND id IN (SELECT account_id FROM payer)
  UNION ALL SELECT kind,value FROM vehicles
  UNION ALL SELECT kind,value FROM visits
  UNION ALL SELECT kind,value FROM mallet_records
   WHERE kind IN ('diagnosis','estimate','flow','inspection','promise','promisePlan','quality','specialPart')
     AND json_extract(value,'$.jobId') IN (SELECT id FROM visits)
  UNION ALL SELECT kind,value FROM mallet_records WHERE kind='promiseSettings' AND EXISTS(SELECT 1 FROM payer)
  `).bind(...args),
  env.DB.prepare(`${payer}
   SELECT o.kind,o.value FROM payer p
   JOIN mallet_records a ON a.kind='asset' AND json_extract(a.value,'$.customerAccountId')=p.account_id
     AND json_extract(a.value,'$.privacyErasedAt') IS NULL
   JOIN mallet_records o ON o.kind='tekmetricOrder' AND json_extract(o.value,'$.assetId')=a.id
     AND json_extract(o.value,'$.customerId') IS NOT NULL
  `).bind(...args),
 ])
 const state:State={version:0,records:{}}
 for(const {kind,value} of result.results)rows(state,kind).push(JSON.parse(value))
 const account=rows(state,'customerAccount')[0]
 if(!account)return null
 const timeZone=shopTimeZone(state),jobsByAsset=new Map<string,Row[]>()
 for(const job of rows(state,'job')){
  const jobs=jobsByAsset.get(job.assetId)??[]
  jobs.push(job)
  jobsByAsset.set(job.assetId,jobs)
 }
 const importedByAsset=new Map<string,{number:number;postedAt:string}[]>()
 for(const {value} of imported.results){
  const order=JSON.parse(value)
  if(tekmetricAccountId(order.shopId,order.customerId)!==account.id)continue
  const history=importedByAsset.get(order.assetId)??[]
  history.push({number:order.repairOrderNumber,postedAt:order.postedDate})
  importedByAsset.set(order.assetId,history)
 }
 const vehicles=rows(state,'asset').sort((a,b)=>a.label.localeCompare(b.label)||a.id.localeCompare(b.id)).map(asset=>{
  const jobs=jobsByAsset.get(asset.id)??[]
  const visit=(job:Row)=>{
   const stage=flowStage(state,job)
   const promise=!['collected','closed'].includes(stage)?currentPromise(state,job.id)?.revisions.at(-1):null
   return {
    id:job.id,title:job.title,stage,startAt:job.startAt,completedAt:job.completedAt??null,
    pickup:promise?{at:promise.pickupAt,timeZone}:null,
   }
  }
  return {
   id:asset.id,label:asset.label,identifier:asset.identifier,
   importedHistory:(importedByAsset.get(asset.id)??[]).sort((a,b)=>Date.parse(b.postedAt)-Date.parse(a.postedAt)||b.number-a.number),
   currentRepairs:jobs.filter(j=>['booked','working'].includes(j.status)).sort((a,b)=>a.startAt.localeCompare(b.startAt)||a.id.localeCompare(b.id)).map(visit),
   completedVisits:jobs.filter(j=>['completed','invoiced'].includes(j.status)).sort((a,b)=>(b.completedAt??b.startAt).localeCompare(a.completedAt??a.startAt)||a.id.localeCompare(b.id)).map(visit),
  }
 })
 return {account:{id:account.id,name:account.name},timeZone,vehicles}
}

export type PortalRepairView=NonNullable<Awaited<ReturnType<typeof portalRepairRecords>>>
