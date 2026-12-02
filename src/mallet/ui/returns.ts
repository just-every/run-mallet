import {starReceiptPanel} from './counter-print'
import {openTermsRelease} from '../receivables'
import {assetType,assetTypeName,requiresReturnReading} from '../asset-types'
import {area,box,e,field,form,money,rows,select,when} from './common'
import {flowRecord} from '../flow'
import {checkReturnConflict,checkReturnFor,handoverTender,invoiceBalance,isDirectCheckPayment} from '../payments'
import {handoverReceiptForJob} from '../returns'
import {readings} from '../mileage'
import {reviewPanel} from './reviews'
import type {Row,State} from '../model'
export function returnFormInput(data:FormData,input:any){
 if(input.command==='return.delegate')input.consent=data.get('consent')==='yes'
 if(input.invoiceRevision!==undefined)input.invoiceRevision=Number(input.invoiceRevision)
 if(input.delegateVersion!==undefined)input.delegateVersion=Number(input.delegateVersion)
}
export function handoverReceipt(r:any){
 return box('Handover receipt',`${r.storageRelease?`<p>${e(r.storageRelease.label)} · ${when(r.storageRelease.at)} · storage frozen at ${money(r.storageRelease.balance.storageCents)}; relinquished lien estimate ${money(r.storageRelease.lienWaivedCents)}.</p>`:''}<p>${e(r.label)}</p><p>Invoice ${e(r.invoiceNumber)} · ${e(r.invoice.customer.label)} · ${e(r.invoice.customer.identifier)} · ${e(r.invoice.customer.customerName)}</p><p>Collected by ${e(r.collectorName)} · recorded by ${e(r.by.name)} · ${when(r.at)}</p><p>Staff collector check: ${e(r.identityEvidence)}</p>${r.delegate?`<p>Delegate authorized by ${e(r.delegate.customerName)}: ${e(r.delegate.evidence)}</p>`:''}${r.mileage?`<p>${r.mileage.unit==='hours'?'Hours-out':'Mileage-out'}: ${e(r.mileage.value)} ${e(r.mileage.unit)} · observed ${when(r.mileage.observedAt)}${r.mileage.regression?' · Reading regression flagged; review the retained mileage history.':''}</p>`:`<p>${e(assetTypeName(r.invoice.customer))}: no odometer reading required.</p>`}<h3>Keys, accessories & valuables</h3><ul>${r.comparison.returned.map((i:any)=>`<li>${e(i.label)}: ${e(i.returnedQuantity)} of ${e(i.quantity)} returned; ${e(i.missingQuantity)} missing</li>`).join('')}</ul><p>${e(r.comparison.discrepancy||'No custody discrepancy recorded.')}</p><p>Checklist acknowledged by ${e(r.comparison.signature.name)} · ${when(r.comparison.signature.at)}</p><p>${e(r.comparison.signature.consent)}</p><h3>Payment & release</h3><p>Invoice total ${money(r.invoice.totals.totalCents)} · ${r.settlement.receipts.length?'Processor-confirmed captured funds '+money(r.settlement.verifiedCents):'No processor confirmation recorded'}</p>${r.settlement.tender?.recordedCents?`<p>Staff-recorded tender for invoice revision ${e(r.invoice.revision)}: ${money(r.settlement.tender.recordedCents)} · ${r.settlement.tender.payments.map((p:any)=>e(p.method)+' '+money(p.amountCents)).join(' · ')}</p>`:''}<p>${e(r.settlement.label)}</p>${r.settlement.accountTerms?`<p>Account ${e(r.settlement.accountTerms.accountName)} · terms reviewed by ${e(r.settlement.accountTerms.currentApproval.by.name)} at ${when(r.settlement.accountTerms.currentApproval.at)} · balance at release ${money(r.settlement.accountTerms.outstandingCents)}. No payment is recorded by release.</p>`:''}${r.settlement.override?`<p>Owner exception: ${e(r.settlement.override.reason)} · ${e(r.settlement.override.by.name)} · ${when(r.settlement.override.at)}</p>`:''}<p>Qualified quality clearance: ${e(r.quality.technician.by.name)} and ${e(r.quality.reviewer.by.name)}. Human judgment, not automated safety certification.</p><h3>Warranty advice & copy</h3><p>${e(r.warrantyAdvice)}</p>`,{id:'handover-receipt'})
}
const checkDescription=(payment:Row)=>payment.check
 ?`Check #${e(payment.check.number)} · ${e(payment.check.payer)} · ${e(payment.check.bank)} · ${e(payment.check.date)}`
 :`Paper check · ${e(payment.reference)}`
export function checkReturnsPanel(s:State,invoice:Row,source:Record<string,string>={}){
 const payments=rows(s,'payment').filter(p=>isDirectCheckPayment(p,invoice))
 return payments.map(p=>{
  const returned=checkReturnFor(s,p.id)
  const summary=`<p>${checkDescription(p)} · ${money(p.amountCents)}</p>`
  if(returned)return summary+`<p><strong>Returned check</strong> · ${e(returned.returnedOn)} · ${e(returned.reason)}. ${money(returned.amountCents)} reopened on this invoice.</p>`
  if(checkReturnConflict(s,invoice,p))return summary+'<p>Reconcile the existing refund or issued credit before recording a return for this check.</p>'
  return summary+form('tender.returnCheck',
   field('Bank return date (UTC)','returnedOn','date','','required')+
   area('Reason for check return','reason','','required maxlength="2000"')+
   '<p>Record the bank’s return against this payment and reopen the invoice balance.</p>',
   'Record returned check',{jobId:invoice.jobId,invoiceId:invoice.id,paymentId:p.id,...source})
 }).join('')
}
function tenderForms(invoice:Row,outstandingCents:number){
 const source={jobId:invoice.jobId,invoiceId:invoice.id,version:invoice.version,invoiceRevision:invoice.revision,returnTo:'return'}
 const amount=field('Amount (USD)','amountUsd','number',outstandingCents/100,'required min="0.01" step="0.01"')
 const reference=field('Unique tender reference','reference','text','','required maxlength="200"')
 const manual=form('payment.record',amount+select('Tender','method',[['cash','Cash'],['other','Shop-defined other tender']])+reference+
  area('Staff tender evidence; name shop-defined tender here','evidence','','required maxlength="2000"'),'Record tender evidence',source)
 const check=form('payment.record',amount+
  field('Check number','checkNumber','text','','required maxlength="100"')+
  field('Payer on check','checkPayer','text','','required maxlength="200"')+
  field('Bank on check','checkBank','text','','required maxlength="200"')+
  field('Check date','checkDate','date','','required')+reference+
  area('Staff check evidence','evidence','','required maxlength="2000"'),'Record paper check',{...source,method:'check'})
 return box('Record staff tender',manual)+box('Record a paper check',check)
}
export function returnPage(s:any,job:any,actor:any){
 const invoice=rows(s,'invoice').find(i=>i.jobId===job.id),collection=flowRecord(s,job.id)?.collection,receipt=handoverReceiptForJob(s,job.id)
 let body=(actor.role==='owner'?`<p><a href="/app/jobs/${e(job.id)}/storage">Storage & notices</a></p>`:'')+`<p><a href="/app/jobs/${e(job.id)}">Back to repair</a> · <a href="/app/jobs/${e(job.id)}/intake">Condition & custody checklists</a></p><p>Complete current quality clearance, ${requiresReturnReading(job.asset)?assetType(job.asset)==='equipment'?'record hours-out, and ': 'record mileage-out, and ':''}have the actual collector acknowledge every custody item. Customer-authorized delegates require retained evidence. Staff-recorded cash, check or other tender can permit release for the exact invoice revision; Mallet does not verify those funds. Stripe evidence is rechecked at handover.</p>`
 const checkReturns=actor.role==='owner'&&invoice?checkReturnsPanel(s,invoice):''
 if(receipt){
  const balance=invoice&&invoiceBalance(s,invoice)
  const current=balance?.returnedCheckCents?box('Current invoice balance',`<p>Balance due ${money(balance.outstandingCents)}</p>`):''
  const replacement=balance?.returnedCheckCents&&balance.outstandingCents?tenderForms(invoice,balance.outstandingCents):''
  return `<div class="narrow">${body}<p><a href="/app/handovers/${e(receipt.id)}/print">Print or save handover receipt</a></p>${starReceiptPanel(s,receipt.id)}${handoverReceipt(receipt)}${checkReturns?box('Paper check history',checkReturns):''}${current}${replacement}${reviewPanel(s,job,actor)}</div>`
 }
 if(collection)return `<div class="narrow">${body}${box('Historical staff collection','<p>This earlier collection was recorded before documented handover shipped. No payment, key or identity verification is inferred from it.</p>')}</div>`
 if(!invoice||!['approved','exported'].includes(invoice.status))return `<div class="narrow">${body}${box('Invoice approval needed','<p>Complete the quality-cleared repair and approve its invoice before handover.</p>')}</div>`
 const balance=invoiceBalance(s,invoice),tender=handoverTender(s,invoice),delegates=rows(s,'returnDelegate').filter(d=>d.jobId===job.id&&!d.revoked),comparisons=rows(s,'intakeComparison').filter(r=>r.jobId===job.id).filter(r=>!rows(s,'intakeComparison').some(other=>other.intakeId===r.intakeId&&(other.n??0)>(r.n??0))),out=readings(s,job.assetId).filter(r=>r.jobId===job.id&&r.stage==='out'),overrides=rows(s,'returnOverride').filter(r=>r.jobId===job.id&&r.expiresAt>new Date().toISOString())
 body+=box('Payment & tender evidence',`<p>${e(invoice.number)} · total ${money(balance.totalCents)} · staff/provider recorded tender ${money(balance.paidCents)}</p><ul>${balance.payments.map((p:any)=>`<li>${money(p.amountCents)} · ${e(p.method)} · ${e(p.receipt?.label??p.label)}${p.check?' · '+checkDescription(p):''}${p.receipt?` · ${p.receipt.livemode?'Live':'Test'} mode · checked ${when(p.receipt.observedAt)}`:''}</li>`).join('')}</ul><p>Stripe receipts must name this invoice in metadata mallet_invoice_id. The shop configures its Stripe secret privately. This check reads processor evidence; it creates no charge or refund. Every collection relying on Stripe rechecks captured, unrefunded, undisputed USD funds. Production installations require live-mode receipts.</p>${form('payment.verifyStripe',field('Stripe payment intent ID','paymentIntentId','text','','required maxlength="200"'),'Check processor receipt',{jobId:job.id,invoiceId:invoice.id,version:invoice.version})}`)
 body+=`<p>${e(tender.label)}. ${money(tender.recordedCents)} is allocated to this invoice revision.</p>`
 if(balance.outstandingCents)body+=tenderForms(invoice,balance.outstandingCents)
 if(checkReturns)body+=box('Paper check history',checkReturns)
 body+=box('Customer delegate authority',form('return.delegate',field('Customer granting authority','customerName','text',job.asset.customerName,'required')+field('Authorized delegate','delegateName','text','','required')+area('Customer authorization evidence','evidence','','required maxlength="2000"')+'<label><input type="checkbox" name="consent" value="yes" required> The customer explicitly authorized this delegate for this repair.</label>','Record delegate authority',{jobId:job.id,version:job.version})+delegates.map(d=>`<p>${e(d.delegateName)} · ${e(d.customerName)} · ${e(d.evidence)}</p>${form('return.revokeDelegate',field('Revocation reason','reason','text','','required'),'Revoke delegate authority',{jobId:job.id,version:job.version,delegateId:d.id,delegateVersion:d.version})}`).join(''))
 if(actor.role==='owner')body+=box('Owner unpaid-release exception',`<p>An exception permits release without verified settlement. It never records payment and expires after 24 hours. Release may end the shop’s possessory lien.</p>${form('return.override',area('Explicit unpaid-release reason','reason','','required maxlength="2000"'),'Permit unpaid release',{jobId:job.id,version:job.version})}`)
 let termsOption='';if(actor.role==='owner'){const assignment=rows(s,'arInvoice').find(r=>r.invoiceId===invoice.id);if(assignment){try{const release=openTermsRelease(s,invoice,actor.id,assignment.id);termsOption=select('Release on commercial account terms','termsAssignmentId',[['','Do not use account terms'],[assignment.id,release.label]])}catch{body+=box('Account terms need review','<p>Open commercial receivables to review current owner authority, active account terms and credit limit before release.</p>')}}}
 body+=box('Document the actual handover',form('flow.collect',termsOption+field('Collected by','collectorName','text',job.asset.customerName,'required maxlength="200"')+select('Collector authority','delegateId',[['','Customer on this repair'],...delegates.map(d=>[d.id,d.delegateName] as [string,string])])+area('Staff identity check evidence — no identity document copies','identityEvidence','','required maxlength="1000"')+select('Signed custody checklist comparison','comparisonId',[['','Choose the collector’s signed comparison'],...comparisons.map(r=>[r.id,`${r.signature.name} · ${r.at}`] as [string,string])])+(requiresReturnReading(job.asset)?select(assetType(job.asset)==='equipment'?'Hours-out reading':'Mileage-out reading','readingId',[['','Record the out reading on the repair first'],...out.filter(r=>assetType(job.asset)!=='equipment'||r.unit==='hours').map(r=>[r.id,`${r.value} ${r.unit} · ${r.observedAt}`] as [string,string])]):'<p>No odometer reading is required for this asset type.</p>')+select('Unpaid-release exception','overrideId',[['','None — require funds, recorded tender or selected account terms'],...overrides.map(o=>[o.id,`${o.by.name} · ${o.reason}`] as [string,string])])+area('Warranty advice and paper receipt instructions','warrantyAdvice','','required maxlength="4000"')+field('Collection note','note','text','','maxlength="2000"')+'<p>Staff record the physical handover. Mallet does not verify the collector’s identity or certify physical safety. The retained receipt includes current quality evidence, custody comparison, mileage and the exact settlement observation, staff tender or owner exception.</p>','Record documented handover',{jobId:job.id,version:job.version,flowVersion:flowRecord(s,job.id)?.version??0}))
 return `<div class="narrow">${body}</div>`
}
