import {rows,type State} from '../model'

type SourceKind = 'payment'|'deposit'|'refund'|'stockCount'|'stockCore'|'creditNote'|'stockSupplierCredit'
type Evidence = {
 key:string
 recordKind:SourceKind
 recordId:string
 at:string
 jobId?:string
 invoiceId?:string
 accountId?:string
 depositId?:string
 paymentId?:string
 coreId?:string
 creditNoteId?:string
}
type Tender = Evidence & {
 kind:'invoice-payment'|'deposit-receipt'|'invoice-refund'|'deposit-refund'|'deposit-allocation'|'account-credit-allocation'
 method:string
 amountCents:number
}
type StockVariance = Evidence & {
 kind:'stock-variance'
 itemId:string
 sku:string
 binId:string
 bin:string
 movementId:string
 expectedMilli:number
 countedMilli:number
 varianceMilli:number
}
type PartsCredit = Evidence & {
 kind:'supplier-core-credit'|'customer-core-credit'|'supplier-return-credit'
 amountCents:number
 rmaId?:string
}
export type CloseSource = Tender|StockVariance|PartsCredit|(Evidence & {kind:'core-return'})

/** Project the native operation and its links, without copying customer or payment evidence text. */
export function closeSources(s:State,include:(at:string)=>boolean):CloseSource[] {
 const sources:CloseSource[]=[]
 const deposits=rows(s,'deposit'),depositAccounts=new Map(deposits.map(d=>[d.id,d.accountId]))
 for(const p of rows(s,'payment')){
  if(!include(p.at))continue
  const kind=p.depositId?'deposit-allocation':p.method==='customer-credit'?'account-credit-allocation':'invoice-payment'
  sources.push({kind,key:'payment:'+p.id,recordKind:'payment',recordId:p.id,at:p.at,
   jobId:p.jobId,invoiceId:p.invoiceId,depositId:p.depositId,accountId:depositAccounts.get(p.depositId),creditNoteId:p.creditNoteId,method:p.method,amountCents:p.amountCents})
 }
 for(const d of deposits){
  const evidence={recordKind:'deposit' as const,recordId:d.id,jobId:d.jobId??undefined,accountId:d.accountId,method:d.method}
  if(include(d.at))sources.push({...evidence,kind:'deposit-receipt',key:'deposit:'+d.id,at:d.at,amountCents:d.amountCents})
  for(const [index,r] of (d.refunds??[]).entries()){
   if(include(r.at))sources.push({...evidence,kind:'deposit-refund',key:`deposit:${d.id}:refund:${index}`,at:r.at,amountCents:r.amountCents})
  }
 }
 for(const r of rows(s,'refund')){
  const outcome=r.history?.find((entry:{status:string})=>entry.status==='refunded')
  if(!outcome||!include(outcome.at))continue
  sources.push({kind:'invoice-refund',key:'refund:'+r.id,recordKind:'refund',recordId:r.id,at:outcome.at,
   jobId:r.jobId,invoiceId:r.invoiceId,paymentId:r.paymentId,creditNoteId:r.creditNoteId,
   method:r.redirect?.method??r.method,amountCents:r.amountCents})
 }
 const movements=new Map(rows(s,'stockMovement').map(m=>[m.id,m]))
 const items=new Map(rows(s,'stockItem').map(item=>[item.id,item]))
 const bins=new Map(rows(s,'stockBin').map(bin=>[bin.id,bin]))
 for(const c of rows(s,'stockCount')){
  if(!c.approval||!include(c.approval.at))continue
  const movement=movements.get(c.approval.movementId)
  sources.push({kind:'stock-variance',key:'stockCount:'+c.id,recordKind:'stockCount',recordId:c.id,at:c.approval.at,
   itemId:c.itemId,sku:items.get(c.itemId)?.sku??c.itemId,binId:c.binId,bin:bins.get(c.binId)?.code??c.binId,
   movementId:c.approval.movementId,expectedMilli:c.expectedMilli,countedMilli:c.countedMilli,
   varianceMilli:movement?.deltaMilli??c.varianceMilli})
 }
 const cores=new Map(rows(s,'stockCore').map(core=>[core.id,core]))
 const rmas=new Map(rows(s,'stockRma').map(rma=>[rma.id,rma]))
 const coresByLine=new Map([...cores.values()].map(core=>[core.invoiceId+':'+core.lineId,core]))
 for(const core of cores.values()){
  const evidence={jobId:core.jobId,invoiceId:core.invoiceId,coreId:core.id}
  if(core.returned&&include(core.returned.at))sources.push({...evidence,kind:'core-return',key:'stockCore:'+core.id,
   recordKind:'stockCore',recordId:core.id,at:core.returned.at})
 }
 for(const note of rows(s,'creditNote')){
  if(!include(note.at))continue
  for(const line of note.lines){
   const core=coresByLine.get(note.invoiceId+':'+line.lineId)
   if(!core)continue
   sources.push({kind:'customer-core-credit',key:`creditNote:${note.id}:${core.id}`,recordKind:'creditNote',recordId:note.id,
    at:note.at,jobId:core.jobId,invoiceId:core.invoiceId,coreId:core.id,amountCents:line.totalCents})
  }
 }
 for(const credit of rows(s,'stockSupplierCredit')){
  if(!include(credit.at))continue
  const core=cores.get(credit.sourceId),rma=rmas.get(credit.sourceId)
  sources.push({kind:credit.sourceKind==='stockCore'?'supplier-core-credit':'supplier-return-credit',
   key:'stockSupplierCredit:'+credit.id,recordKind:'stockSupplierCredit',recordId:credit.id,at:credit.at,
   coreId:core?.id,rmaId:rma?.id,jobId:core?.jobId??rma?.jobId,invoiceId:core?.invoiceId,amountCents:credit.amountCents})
 }
 return sources.sort((a,b)=>a.at.localeCompare(b.at)||a.key.localeCompare(b.key))
}
