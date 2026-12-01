import {bump,event,expectVersion,fail,find,rows,who,type Context,type Handler,type Row,type State} from './model'
import {estimates} from './estimates'
import {authorizedCap,estimateForWork,supersededSubstitute} from './supplement-scope'
import {preparePurchase,purchaseStatus} from './purchasing'
import {staffPartQuote,type StaffPartQuote} from './supplier-orders'
import {synchronizeSpecialPart} from './special-parts'
import {promiseProjection} from './promises'
import {openJob} from './workshop'

export const alternativeCommands=['specialPart.quote','specialPart.prepareAlternative']
type Alternative = {purchaseId:string;quoteId:string;estimateId:string|null;lineId:string|null}

function purchaseFor(s:State,part:Row) {
 return rows(s,'purchaseOrder').find(po=>po.id===part.alternative?.purchaseId)
}
export function activeAlternative(s:State,part:Row) {
 const po=purchaseFor(s,part)
 return po?.approval&&!po.shortClose?po:undefined
}
function alternativeReceipts(s:State,part:Row) {
 const purchaseIds=new Set((s.records.purchaseOrder??[]).filter(po=>po.specialPartId===part.id&&po.approval).map(po=>po.id))
 return (s.records.purchaseReceipt??[]).filter(receipt=>purchaseIds.has(receipt.purchaseId))
}
export function remainingAlternativeQuantity(s:State,part:Row) {
 return part.charge.quantityMilli-alternativeReceipts(s,part).reduce((total,receipt)=>total+receipt.quantityMilli,0)
}
function consentFor(s:State,alternative:Alternative|undefined) {
 if(!alternative?.estimateId)return undefined
 const estimate=rows(s,'estimate').find(e=>e.id===alternative.estimateId)
 return estimate?.authorisation?.revision===1&&estimate.authorisation.lineIds.includes(alternative.lineId)?estimate:undefined
}
export function alternativeHasConsent(s:State,part:Row) {
 return Boolean(consentFor(s,part.alternative))
}
export function mustReceiveAlternative(s:State,part:Row) {
 return !!activeAlternative(s,part)||alternativeHasConsent(s,part)||remainingAlternativeQuantity(s,part)<part.charge.quantityMilli
}
function remainingOriginal(c:Context,job:Row,part:Row) {
 const {estimate,rev}=estimateForWork(c.s,job,part)
 const line=rev.lines.find((line:Row)=>line.id===part.lineId)
 if(!line||!estimate.authorisation.lineIds.includes(line.id))fail('NOT_AUTHORISED','The original part charge is no longer authorized.')
 const used=job.actuals.filter((a:any)=>a.estimateId===estimate.id&&a.revision===rev.n&&a.lineId===line.id).reduce((n:number,a:any)=>n+a.quantityMilli,0)
 if(authorizedCap(c.s,estimate,line)-used!==part.charge.quantityMilli)fail('ALTERNATIVE_SCOPE','The remaining authorized quantity changed. Review the repair scope before sourcing.')
}
function quoteIssues(s:State,job:Row,part:Row,quote:StaffPartQuote,now:string) {
 const item=rows(s,'stockItem').find(row=>row.id===quote.itemId),asset=find(s,'asset',job.assetId)
 const receipts=alternativeReceipts(s,part),remaining=part.charge.quantityMilli-receipts.reduce((total,receipt)=>total+receipt.quantityMilli,0)
 const issues:string[]=[]
 if(quote.fitment!=='fits')issues.push(quote.fitment==='incompatible'?'Incompatible fitment':'Fitment unverified')
 if(quote.quality!=='meets')issues.push('Quality or warranty requirements unmet or unverified')
 if(quote.availableMilli<remaining)issues.push('Insufficient quoted stock')
 if((quote.quantityMilli??part.charge.quantityMilli)!==remaining&&!part.receipt)issues.push('Record a quote for the outstanding quantity')
 if(receipts.some(receipt=>receipt.itemId!==quote.itemId))issues.push('Outstanding units must match the substitute already received')
 const consent=consentFor(s,part.alternative)
 const previous=(consent||receipts.length)&&part.quotes.find((q:StaffPartQuote)=>q.id===part.alternative.quoteId)
 if(previous&&previous.customerUnitCents!==quote.customerUnitCents)issues.push('Keep the existing authorized customer price for the outstanding units')
 if(consent&&previous&&previous.itemId!==quote.itemId)issues.push('Use a quote for the same customer-approved part')
 if(quote.cutoffAt<=now)issues.push('Quote cutoff passed')
 if(asset.version!==quote.assetVersion||item?.version!==quote.itemVersion)issues.push('Vehicle or stock item changed since the fitment check')
 const validDrafts=new Set(rows(s,'specialPart').filter(p=>!p.receipt).map(p=>p.alternative?.purchaseId))
 const openPurchases=rows(s,'purchaseOrder').filter(po=>po.id!==part.alternative?.purchaseId&&!po.closed&&!po.shortClose&&
  (!po.specialPartId||po.approval||validDrafts.has(po.id))&&purchaseStatus(s,po).lines.some((line:any)=>line.jobId===job.id&&line.itemId===quote.itemId&&line.backorderMilli>0))
 if(openPurchases.length)issues.push('This part already has open purchasing demand on this repair')
 return {issues,openPurchases:openPurchases.map(po=>({id:po.id,reference:po.reference,status:po.status,expectedAt:po.expectedAt}))}
}

export function compareAlternatives(s:State,job:Row,part:Row,now:string) {
 const timing=(eta?:string)=>{
  const projected=promiseProjection(s,job,now,new Set<string>(),eta?{specialPartId:part.id,eta}:undefined)
  return {earliestFinishAt:projected.earliestFinishAt,pickupAt:projected.pickupAt??null,status:projected.status,
   fitsBookedSlot:projected.earliestFinishAt<=job.endAt}
 }
 const quotes:StaffPartQuote[]=part.quotes??[]
 const consent=consentFor(s,part.alternative)
 return {
  jobId:job.id,version:job.version,specialPartId:part.id,partVersion:part.version,
  requiredQuantity:part.charge.quantity,outstandingQuantity:part.receipt?0:remainingAlternativeQuantity(s,part)/1000,
  authorizedUnitCents:consent?.revisions[0].lines[0].unitCents??part.charge.unitCents,
  current:timing(),physicalReceiptPending:!part.receipt,alternative:part.alternative??null,
  quotes:quotes.map(quote=>({...quote,...quoteIssues(s,job,part,quote,now),pickup:timing(quote.eta)}))
   .sort((a,b)=>Number(Boolean(a.issues.length))-Number(Boolean(b.issues.length))||a.totalCents-b.totalCents||a.eta.localeCompare(b.eta)),
 }
}

export function selectedPartQuote(s:State,job:Row,part:Row,quoteId:unknown,now:string):StaffPartQuote {
 const quote:StaffPartQuote|undefined=part.quotes?.find((q:StaffPartQuote)=>q.id===quoteId)
 if(!quote)fail('NOT_FOUND','Choose a staff-recorded quote for this backorder.',null,404)
 const {issues}=quoteIssues(s,job,part,quote,now)
 if(issues.length)fail('ALTERNATIVE_QUOTE',issues.join('. ')+'.')
 return quote
}

export const partAlternatives:Handler=(c,command,p)=>{
 if(!alternativeCommands.includes(command))return
 if(!['owner','admin'].includes(c.actor.role)&&!(command==='specialPart.prepareAlternative'&&c.actor.role==='agent'&&c.actor.attribution))fail('FORBIDDEN','Only service advisors record quotes or prepare substitute orders.',null,403)
 const job=openJob(c,p),part=find(c.s,'specialPart',p.specialPartId)
 if(part.jobId!==job.id)fail('NOT_FOUND','Use the backorder on this repair.',null,404)
 expectVersion(part,p.partVersion)
 if(part.receipt)fail('PART_RECEIVED','The special part already has a physical receipt.')
 if(activeAlternative(c.s,part))fail('ALTERNATIVE_ORDERED','Review the approved substitute purchase order and its receiving history.')
 const asset=find(c.s,'asset',job.assetId)
 if(command==='specialPart.quote'){
  const consent=consentFor(c.s,part.alternative)
  const authorizedUnitCents=consent?.revisions[0].lines[0].unitCents??part.charge.unitCents
  const quote=staffPartQuote(c,asset,p,remainingAlternativeQuantity(c.s,part),authorizedUnitCents)
  const saved=bump(c.s,'specialPart',part,{quotes:[...(part.quotes??[]),quote]})
  event(c,command,job.id,part.id,{quoteId:quote.id})
  return saved
 }
 const quote=selectedPartQuote(c.s,job,part,p.quoteId,c.now),prior=consentFor(c.s,part.alternative)
 if(!prior)remainingOriginal(c,job,part)
 const po=preparePurchase(c,{reference:p.reference,supplier:quote.supplier,shipTo:p.shipTo,expectedAt:quote.eta,
  taxCents:quote.taxCents,freightCents:quote.freightCents,lines:[{itemId:quote.itemId,quantity:remainingAlternativeQuantity(c.s,part)/1000,unitCents:quote.unitCents,jobId:job.id}]})
 const reason='Backorder substitute · '+quote.sku
 const supplement=prior??(quote.customerUnitCents===part.charge.unitCents?null:estimates(c,'estimate.prepare',{
  jobId:job.id,version:job.version,supplement:true,reason,lines:[{kind:'part',description:quote.name+' · '+quote.sku,
   quantity:part.charge.quantity,unitCents:quote.customerUnitCents,replaces:{estimateId:part.estimateId,revision:part.revision,lineId:part.lineId}}],
 }))
 if(supplement&&!prior)supplement.substituteFor=part.id
 const alternative={purchaseId:po.id,quoteId:quote.id,estimateId:supplement?.id??null,lineId:supplement?.revisions[0].lines[0].id??null}
 const saved=bump(c.s,'specialPart',part,{alternative})
 po.specialPartId=part.id
 po.staffQuoteId=quote.id
 event(c,command,job.id,part.id,alternative)
 return {id:saved.id,version:saved.version,purchase:po,supplement:prior?{id:prior.id,version:prior.version,status:prior.status,reused:true}:supplement,pickup:compareAlternatives(c.s,job,saved,c.now).quotes.find(q=>q.id===quote.id)?.pickup}
}

export function assertAlternativeDecision(s:State,estimate:Row) {
 if(supersededSubstitute(s,estimate))fail('ALTERNATIVE_SUPERSEDED','This substitute draft has been superseded. Review the current backorder.')
}

export function assertAlternativePurchase(c:Context,po:Row) {
 if(!po.specialPartId)return
 const part=find(c.s,'specialPart',po.specialPartId),job=find(c.s,'job',part.jobId)
 if(part.receipt||part.alternative?.purchaseId!==po.id)fail('ALTERNATIVE_SUPERSEDED','Review the current substitute draft for this backorder.')
 openJob(c,{jobId:job.id,version:job.version})
 selectedPartQuote(c.s,job,part,part.alternative.quoteId,c.now)
 if(part.alternative.estimateId){
  if(!alternativeHasConsent(c.s,part))fail('ALTERNATIVE_CONSENT','Record fresh customer approval of the substitute estimate before approving this PO.')
 }else remainingOriginal(c,job,part)
}

export function receiveAlternative(c:Context,po:Row,receipt:Row) {
 if(!po.specialPartId)return
 const part=find(c.s,'specialPart',po.specialPartId),job=find(c.s,'job',part.jobId)
 if(part.receipt||part.alternative?.purchaseId!==po.id||remainingAlternativeQuantity(c.s,part)!==0)fail('ALTERNATIVE_RECEIVING','Receive the full outstanding quantity on the current substitute PO.')
 const physical={receivedAt:receipt.at,reference:receipt.reference,quantityMilli:part.charge.quantityMilli,
  purchaseId:po.id,purchaseReceiptIds:alternativeReceipts(c.s,part).map(r=>r.id).sort(),by:who(c),at:c.now}
 synchronizeSpecialPart(c,job,bump(c.s,'specialPart',part,{receipt:physical}),'received')
}
