import {utcDate} from './receivables'
import {returnedPrincipal} from './stripe/return-ledger'
import {event,expectVersion,fail,find,integer,put,rows,text,who,choice,type Context,type Handler,type State,type Row} from './model'
export const depositReferenceUsed=(s:State,reference:string)=>rows(s,'deposit').some(d=>d.reference===reference||(d.refunds??[]).some((r:any)=>r.reference===reference))
export const manualTenderMethods=['cash','check','other'] as const

/** A counter return restores only the portion allocated from this same source. */
export function counterCreditUsed(s:State,sourceKind:'deposit'|'creditNote',sourceId:string){
 return rows(s,'counterReceipt').reduce((total,receipt)=>total+(receipt.kind==='return'?-1:1)*receipt.tenders
  .filter((t:any)=>t.credit?.kind===sourceKind&&t.credit.sourceId===sourceId)
  .reduce((sum:number,t:any)=>sum+t.amountCents,0),0)
}

export const paymentCommands=['payment.record','payment.verified','tender.returnCheck'] as const
export const publicInvoiceSnapshot=(invoice:Row)=>{const {billing,...snapshot}=invoice;return structuredClone(snapshot)}
export const checkReturnFor=(s:State,paymentId:string)=>s.records.checkReturn?.find(r=>r.paymentId===paymentId)
export function isDirectCheckPayment(payment:Row,invoice:Row){
 return payment.method==='check'&&payment.verified===false&&!payment.depositId&&
  payment.invoiceId===invoice.id&&payment.jobId===invoice.jobId&&
  payment.invoiceRevision===invoice.revision&&payment.invoiceTotalCents===invoice.totals.totalCents
}
export const invoiceBalance=(s:State,i:Row)=>{
 const payments=rows(s,'payment').filter(p=>p.invoiceId===i.id),credits=rows(s,'creditNote').filter(n=>n.invoiceId===i.id),refunds=rows(s,'refund').filter(r=>r.invoiceId===i.id)
 const returnedCents=payments.reduce((n,p)=>n+returnedPrincipal(s,p.id),0)
 const returnedCheckCents=(s.records.checkReturn??[]).filter(r=>r.invoiceId===i.id).reduce((n,r)=>n+r.amountCents,0)
 const creditedCents=credits.reduce((n,r)=>n+r.totals.totalCents,0),refundedCents=refunds.filter(r=>(r.redirect?.status??r.status)==='refunded').reduce((n,r)=>n+r.amountCents,0),accountCreditCents=credits.filter(n=>n.destination==='account-credit'||refunds.some(r=>r.creditNoteId===n.id&&r.redirect?.destination==='account-credit')).reduce((n,r)=>n+r.totals.totalCents,0),paidCents=payments.reduce((n,p)=>n+p.amountCents,0)-refundedCents-accountCreditCents-returnedCents-returnedCheckCents
 return {totalCents:i.totals.totalCents,creditedCents,refundedCents,returnedCents,returnedCheckCents,adjustedTotalCents:i.totals.totalCents-creditedCents,paidCents,outstandingCents:Math.max(0,i.totals.totalCents-creditedCents-paidCents),payments}
}
/** Only staff tender allocated to this exact immutable price revision opens handover. */
export function handoverTender(s:State,invoice:Row){
 const payments=rows(s,'payment').filter(p=>p.invoiceId===invoice.id&&p.invoiceRevision===invoice.revision&&p.invoiceTotalCents===invoice.totals.totalCents&&p.verified===false&&['cash','check','other'].includes(p.method)&&!checkReturnFor(s,p.id))
 const balance=invoiceBalance(s,invoice),recordedCents=Math.max(0,Math.min(payments.reduce((n,p)=>n+p.amountCents-rows(s,'refund').filter(r=>r.paymentId===p.id&&(r.redirect?.status??r.status)==='refunded').reduce((sum,r)=>sum+r.amountCents,0),0),balance.paidCents))
 return {recordedCents,payments,label:'Tender recorded by staff; Mallet did not verify funds'+(payments.some(p=>p.method==='check')?'; check not cleared':'')}
}
export function checkReturnConflict(s:State,invoice:Row,payment:Row){
 if(rows(s,'refund').some(r=>r.paymentId===payment.id)||rows(s,'taxCreditBasis').some(b=>b.allocations.some((a:any)=>a.paymentId===payment.id)))return true
 const balance=invoiceBalance(s,invoice)
 const remaining=balance.payments.reduce((sum,p)=>sum+p.amountCents,0)-balance.returnedCheckCents-payment.amountCents
 return remaining<balance.creditedCents
}
function recordCheckReturn(c:Context,p:any){
 if(c.actor.role!=='owner')fail('FORBIDDEN','Only the current owner records a returned check.',null,403)
 const invoice=find(c.s,'invoice',p.invoiceId),payment=find(c.s,'payment',p.paymentId)
 if(!isDirectCheckPayment(payment,invoice))fail('CHECK_RETURN_SOURCE','Choose an original paper check recorded directly against this invoice revision.')
 const returnedOn=utcDate(p.returnedOn),reason=text(p.reason,'reason for the returned check',2000)
 if(returnedOn<payment.at.slice(0,10)||returnedOn>c.now.slice(0,10))fail('CHECK_RETURN_DATE','Use a return date between the original payment and today.')
 const prior=checkReturnFor(c.s,payment.id)
 if(prior){
  if(prior.returnedOn===returnedOn&&prior.reason===reason)return prior
  fail('CHECK_RETURN_REPLAY','A return is already recorded for this original check.')
 }
 if(checkReturnConflict(c.s,invoice,payment))fail('CHECK_RETURN_CONFLICT','This check has a linked refund or credit, or its return would leave issued credit without enough tender. Reconcile the credit and payment first.')
 const row=put(c.s,'checkReturn',{jobId:invoice.jobId,invoiceId:invoice.id,invoiceRevision:invoice.revision,paymentId:payment.id,amountCents:payment.amountCents,returnedOn,reason,by:who(c),at:c.now})
 event(c,'tender.returnCheck',invoice.jobId,row.id,{paymentId:payment.id,amountCents:row.amountCents})
 return row
}
export const payments:Handler=(c,command,p)=>{
 if(!(paymentCommands as readonly string[]).includes(command))return
 if(command==='tender.returnCheck')return recordCheckReturn(c,p)
 if(!['owner','admin'].includes(c.actor.role))fail('FORBIDDEN','Only an owner or service advisor records tender.',null,403)
 const invoice=find(c.s,'invoice',p.invoiceId);expectVersion(invoice,p.version)
 if(!['approved','exported'].includes(invoice.status))fail('PAYMENT_INVOICE','Approve the exact invoice before allocating tender.')
 if(p.invoiceRevision!==undefined&&p.invoiceRevision!==invoice.revision)fail('REVISION','Record tender against the exact current invoice revision.')
 if(command==='payment.verified'){
  const receipt=p.receipt,reference='stripe:'+text(receipt.paymentIntentId,'processor payment id',200),amountCents=integer(receipt.amountCents,'captured amount',1),prior=rows(c.s,'payment').find(x=>x.reference===reference)
  if(prior){if(prior.invoiceId===invoice.id&&prior.invoiceRevision===invoice.revision&&prior.invoiceTotalCents===invoice.totals.totalCents&&prior.amountCents===amountCents)return prior;fail('PAYMENT_REPLAY','This processor receipt already belongs to a different payment allocation.')}
  if(depositReferenceUsed(c.s,reference))fail('PAYMENT_REPLAY','This reference already records a deposit operation.')
  if(amountCents>invoiceBalance(c.s,invoice).outstandingCents)fail('PAYMENT_AMOUNT','Do not apply a processor receipt beyond the invoice balance.')
  const row=put(c.s,'payment',{jobId:invoice.jobId,invoiceId:invoice.id,invoiceNumber:invoice.number,invoiceRevision:invoice.revision,invoiceTotalCents:invoice.totals.totalCents,amountCents,method:'stripe',reference,verified:true,receipt,by:who(c),at:c.now});event(c,command,invoice.jobId,row.id,{amountCents,method:'stripe'});return row
 }
 const amountCents=integer(p.amountCents,'tender amount in USD cents',1),method=choice(p.method,manualTenderMethods,'manual tender'),reference=text(p.reference,'unique tender reference',200),evidence=text(p.evidence,'staff tender evidence',2000)
 const check=method==='check'&&(p.returnTo==='return'||[p.checkNumber,p.checkPayer,p.checkBank,p.checkDate].some(value=>value!==undefined))?{
  number:text(p.checkNumber,'check number',100),payer:text(p.checkPayer,'check payer',200),bank:text(p.checkBank,'check bank',200),date:utcDate(p.checkDate)
 }:undefined
 if(check&&check.date>c.now.slice(0,10))fail('INPUT','Use a check date on or before today.',null,400)
 const prior=rows(c.s,'payment').find(x=>x.reference===reference)
 if(prior){
  const sameCheck=check
   ? prior.check?.number===check.number&&prior.check.payer===check.payer&&prior.check.bank===check.bank&&prior.check.date===check.date
   : !prior.check
  if(prior.invoiceId===invoice.id&&prior.invoiceRevision===invoice.revision&&prior.invoiceTotalCents===invoice.totals.totalCents&&
   prior.amountCents===amountCents&&prior.method===method&&prior.evidence===evidence&&sameCheck)return prior
  fail('PAYMENT_REPLAY','This tender reference already has different allocation or evidence.')
 }
 if(depositReferenceUsed(c.s,reference))fail('PAYMENT_REPLAY','This reference already records a deposit operation.')
 if(amountCents>invoiceBalance(c.s,invoice).outstandingCents)fail('PAYMENT_AMOUNT','Do not allocate more than this invoice’s outstanding balance.')
 const row=put(c.s,'payment',{jobId:invoice.jobId,invoiceId:invoice.id,invoiceNumber:invoice.number,invoiceRevision:invoice.revision,invoiceTotalCents:invoice.totals.totalCents,amountCents,method,reference,evidence,...(check?{check}:{}),verified:false,label:'Tender recorded by staff; Mallet did not verify funds'+(method==='check'?'; check not cleared':''),by:who(c),at:c.now});event(c,command,invoice.jobId,row.id,{amountCents,method});return row
}
