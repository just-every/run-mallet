import {box,e,field,area,form,money,rows,select,when} from './common'
import {documentHtml,documentRecipient} from '../invoice-documents'
import {isManualRefundTender,refundableParts,unreservedTenderCents,type CreditPreview} from '../credits'
import {invoiceBalance} from '../payments'
import type {Row,State} from '../model'

const tenderName=(method:string)=>({cash:'Cash',check:'Check',other:'Other manual tender'})[method]??method
const refundStatuses:Record<string,string>={unsubmitted:'Awaiting manual refund',refunded:'Refund recorded',failed:'Refund failed',disputed:'Refund disputed'}
export const invoiceRefundPath=(invoiceId:string)=>'/app/invoices/'+encodeURIComponent(invoiceId)+'#refunds'

export function invoiceRefundPanel(s:State,invoice:Row,limit=Infinity) {
 const balance=invoiceBalance(s,invoice),parts=refundableParts(s,invoice)
 const tenders=balance.payments.filter(p=>isManualRefundTender(p.method)&&unreservedTenderCents(s,p)>0)
 const refunds=rows(s,'refund').filter(r=>r.invoiceId===invoice.id&&isManualRefundTender(r.method)).map(refund=>{
  const note=rows(s,'creditNote').find(n=>n.id===refund.creditNoteId)
  if(!note)return ''
  const payment=balance.payments.find(p=>p.id===refund.paymentId)
  const status=refundStatuses[refund.status]??refund.status
  const record=refund.status!=='refunded'&&refund.amountCents<=limit?form('invoiceRefund.record',
   select('Observed refund outcome','status',[['','Select an outcome'],['refunded','Refunded'],['failed','Failed'],['disputed','Disputed']])+
   area('Refund outcome evidence','evidence','','required maxlength="2000"')+
   '<label class="check"><input type="checkbox" name="confirm" value="record-refund" required> I confirm this outcome for the displayed amount and original tender.</label>',
   'Record manual refund',{invoiceId:invoice.id,refundId:refund.id,version:refund.version}):''
  const returned=note.lines.map((line:Row)=>`${e(line.description)} × ${e(line.quantity)}`).join(', ')
  return `<li class="plain"><strong>${e(note.number)} · ${money(refund.amountCents)} · ${e(tenderName(refund.method))}</strong><p>${e(status)} · Sales tax reversal ${money(note.totals.salesTaxCents)}</p><p>Returned items ${returned}</p>${payment?`<p>Original tender ${e(tenderName(payment.method))} · ${e(payment.reference)}</p>`:''}${record}</li>`
 }).join('')
 const start=parts.length&&tenders.length?form('invoiceRefund.preview',
  select('Returned part','part',parts.map(({line,source,remainingMilli})=>[JSON.stringify(source),line.description+' · '+remainingMilli/1000+' available']))+
  field('Returned quantity','quantity','number','','required min="0.001" step="0.001"')+
  select('Original tender','paymentId',tenders.map(p=>[p.id,tenderName(p.method)+' · '+p.reference+' · '+money(unreservedTenderCents(s,p))+' available']))+
  area('Return reason','reason','','required maxlength="2000"')+
  area('Customer refund instruction','consentEvidence','','required maxlength="2000"'),
  'Preview credit note',{invoiceId:invoice.id,version:invoice.version}):'<p>No returnable parts with available manual tender.</p>'
 return box('Refund a returned part',`<p>${e(invoice.number)} · Original invoice total ${money(balance.totalCents)}</p>
 ${Number.isFinite(limit)?`<p>Your refund limit is ${money(limit)} per credit note.</p>`:''}
 <p data-invoice-balance>Credit notes ${money(balance.creditedCents)} · Adjusted total ${money(balance.adjustedTotalCents)} · Recorded tender net of adjustments ${money(balance.paidCents)} · Refunds recorded ${money(balance.refundedCents)} · Balance due ${money(balance.outstandingCents)}</p>
 ${start}${refunds?`<h3>Manual refunds</h3><p>Make the refund outside Mallet using the original tender, then record the observed outcome here.</p><ul class="list">${refunds}</ul>`:''}`,{id:'refunds'})
}

export function invoiceRefundReview(review:CreditPreview,payment:Row,instruction:{reason:string;consentEvidence:string},proof:string){
 const line=review.lines[0]
 return box('Review returned part credit',`<p>${e(review.invoiceNumber)} · ${e(line.description)} · Quantity ${e(line.quantity)}</p>
 <p>Before tax ${money(review.totals.subtotalCents)} · Sales tax reversal ${money(review.totals.salesTaxCents)} · Total credit ${money(review.totals.totalCents)}</p>
 <p>Original tender ${e(tenderName(payment.method))} · ${e(payment.reference)}</p>
 <p>Return reason</p><p>${e(instruction.reason)}</p><p>Customer refund instruction</p><p>${e(instruction.consentEvidence)}</p>
 <p>Issuing the credit note reserves this amount for the refund. Record the manual refund after observing the outcome.</p>
 ${form('invoiceRefund.issue','<label class="check"><input type="checkbox" name="confirm" value="issue-credit" required> I approve this exact credit note.</label>','Issue credit note',{invoiceId:review.invoiceId,proof})}
 <p><a href="${e(invoiceRefundPath(review.invoiceId))}">Back to invoice</a></p>`)
}

export function invoiceDocumentsPage(s:State,invoice:Row){
 const docs=rows(s,'invoiceDocument').filter(d=>d.invoiceId===invoice.id).sort((a,b)=>a.sequence-b.sequence),latest=docs.at(-1)
 let to='';try{to=documentRecipient(s,invoice)}catch{}
 return `<p><a href="/app/invoices/${e(invoice.id)}/payment">Collect payment with Stripe</a></p>`+invoiceRefundPanel(s,invoice)+box('Issue customer invoice',`<p>${e(invoice.number)} · ${money(invoice.totals.totalCents)} USD. Original amounts and tax basis stay unchanged. Financial corrections use credit notes.</p>${form('invoice.issue',field('Unique issue reference','reference','text','','required')+area('Reviewed warranty terms','warrantyTerms',latest?.warrantyTerms??'Contact the shop for the applicable warranty terms.','required maxlength="4000"')+(latest?field('Correction reason','reason','text','','required'):'')+'<p>Review the exact invoice and warranty terms before issuing. Issuing creates a permanent copy and sends nothing.</p>','Issue exact invoice copy',{invoiceId:invoice.id,version:invoice.version,confirm:'issue-invoice',...(latest?{corrects:latest.id}:{})})}`)+docs.map(d=>{
 const delivery=rows(s,'invoiceDelivery').find(r=>r.documentId===d.id)
 const label=delivery?delivery.status==='accepted'?'Handed to the mail provider; delivery is not confirmed.':delivery.status==='development'?'Saved in development; not sent.':delivery.status==='failed'?'Mail provider refused the message.':'Delivery is unconfirmed; no automatic retry.':''
 return box(d.number,`<p>Issued ${when(d.at)}${d.corrects?' · Corrects '+e(d.correctsNumber):''}</p><p><a href="/app/invoice-documents/${e(d.id)}/print">Print issued copy</a> · <a href="/api/mallet/invoice-documents/${e(d.id)}.pdf">Download exact PDF</a> · <a href="/api/mallet/invoice-documents/${e(d.id)}.txt">Download exact text</a></p>${documentHtml(d)}${delivery?'<p role="status">'+e(label)+'</p>':to&&d.id===latest?.id?form('invoice.send',`<p>Email to ${e(to)}. Review the private contents and the customer's explicit request before sending. Text delivery is unavailable.</p>${field('Email consent evidence','consentEvidence','text','','required maxlength="2000"')}<label class="check"><input type="checkbox" name="consent" value="yes" required> Customer explicitly requested this invoice by email</label>`,'Email exact invoice copy',{documentId:d.id,version:d.version,to,confirm:'email-invoice',invoiceId:invoice.id}):'<p>Review the current payer address before emailing.</p>'}`)
 }).join('')
}
