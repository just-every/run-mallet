import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {canonicalJson} from '@runeditrun/rer/modules/portability'
import type {Actor} from '../auth'
import {flowRecord} from '../flow'
import {invoicePdf} from '../invoice-documents'
import {bump,event,expectVersion,fail,find,put,rows,text,who,type Handler,type Row,type State} from '../model'
import {money} from '../ui/common'

export const disputeCommands=['stripe.disputeRecord','stripe.disputeApprove']
export const canManageDisputes=(actor:Actor)=>actor.role==='owner'||actor.staff?.role==='manager'
export const paymentPath=(invoiceId:string)=>`/app/invoices/${encodeURIComponent(invoiceId)}/payment`
const hash=(content:string|Uint8Array)=>createHash('sha256').update(content).digest('hex')
const total=(t:Row)=>`Subtotal ${money(t.subtotalCents)} · sales tax ${money(t.salesTaxCents)} · total ${money(t.totalCents)} USD`
const lineAmount=(line:Row)=>[
 `${line.description} · ${line.quantity} × ${money(line.unitCents)} · unit discount ${money(line.unitDiscountCents??0)} · ${line.kind}`,
 `Subtotal ${money(line.subtotalCents)} · tax ${money(line.salesTaxCents)} (${line.taxable?line.taxRatePercent+'%':'exempt'}) · total ${money(line.totalCents)}`,
]

export function disputeInvoice(s:State,id:unknown,location?:string) {
 const invoice=find(s,'invoice',id),job=find(s,'job',invoice.jobId)
 if(!['approved','exported'].includes(invoice.status)||location&&[invoice,job].some(r=>(r.location??r.locationId??'shop')!==location))
  fail('NOT_FOUND','This issued invoice is unavailable.',null,404)
 return invoice
}

export function disputeCase(s:State,invoice:Row,id:unknown) {
 const dispute=find(s,'stripeDispute',id)
 if(dispute.jobId!==invoice.jobId||dispute.invoiceId!==invoice.id||dispute.invoiceRevision!==invoice.revision)
  fail('DISPUTE_SCOPE','This processor case does not belong to the exact invoice.',null,404)
 return dispute
}

function authorizationEvidence(s:State,jobId:string,estimateId:string,revision:number,consent:Row) {
 const estimate=rows(s,'estimate').find(r=>r.id===estimateId&&r.jobId===jobId)
 const exact=estimate?.revisions.find((r:Row)=>r.n===revision)
 if(!exact||!Array.isArray(consent.lineIds)||canonicalJson(consent)!==canonicalJson(estimate?.authorisation))return null
 const authorized=exact.lines.filter((line:Row)=>consent.lineIds.includes(line.id))
 if(authorized.length!==consent.lineIds.length)return null
 const content=[
  `Estimate ${estimateId} · revision ${revision}`,
  `${consent.customerName} · ${consent.method} · ${consent.at}`,`Recorded by ${consent.recordedBy.name}`,
  ...authorized.flatMap((line:Row)=>[`Authorized line ${line.id}`,...lineAmount(line)]),
  `Authorized amounts: ${total(consent.totals)}`,
 ]
 if(consent.method==='signed link'){
  const link=rows(s,'approvalLink').find(r=>r.id===consent.linkId&&r.jobId===jobId&&r.estimateId===estimateId&&r.revision===revision)
  const {receipt,receiptSha256}=link?.decision??{}
  if(!receipt||receipt.linkId!==link?.id||receipt.jobId!==jobId||receipt.estimateId!==estimateId||receipt.revision!==revision||
   receipt.typedName!==consent.customerName||receipt.at!==consent.at||receipt.email!==consent.email||
   !Array.isArray(receipt.approved)||!Array.isArray(receipt.declined)||
   canonicalJson(receipt.approved.map((line:Row)=>line.lineId).sort())!==canonicalJson([...consent.lineIds].sort())||
   !Number.isSafeInteger(receipt.revisionTotalCents)||canonicalJson(receipt.approvedTotals)!==canonicalJson(consent.totals)||
   hash(canonicalJson(receipt))!==receiptSha256)return null
  content.push(
   `Signed receipt ${receipt.linkId} · ${receipt.email}`, `Receipt SHA-256 ${receiptSha256}`,
   `Full estimate before the customer's selections: ${money(receipt.revisionTotalCents)} USD`,
   receipt.consent,receipt.signature,
   ...receipt.declined.map((line:Row)=>`Declined line ${line.lineId}: ${line.description} · ${line.quantity} × ${money(line.unitCents)} · tax ${money(line.salesTaxCents)} · total ${money(line.totalCents)} USD`),
  )
 }else content.push(consent.evidence)
 if(consent.fleet)content.push(`Fleet authorization: ${consent.fleet.authorizer.name} · PO ${consent.fleet.po}`,consent.fleet.evidence,consent.fleet.label)
 return content
}

export function packetEvidence(s:State,invoice:Row) {
 const handoverId=flowRecord(s,invoice.jobId)?.collection?.handoverId
 const handover=rows(s,'handover').find(r=>r.id===handoverId)
 const snapshot=handover?.invoice
 if(!handover||handover.jobId!==invoice.jobId||handover.invoiceId!==invoice.id||snapshot?.id!==invoice.id||snapshot.jobId!==invoice.jobId||snapshot.revision!==invoice.revision||snapshot.number!==invoice.number||!snapshot.approval) return null
 const {technician,reviewer}=handover.quality??{}
 if(!technician||reviewer?.safetyDecision!=='safe'||reviewer.technicianSignoffId!==technician.id||
  reviewer.by.id===technician.by.id||reviewer.fingerprint!==technician.fingerprint) return null
 const decisions:Row[]=(snapshot.sources??[{estimateId:snapshot.estimateId,revision:snapshot.estimateRevision,customerAuthorisation:snapshot.customerAuthorisation}]).filter((source:Row)=>source.customerAuthorisation)
 if(!decisions.length||!snapshot.lines?.length||!snapshot.lines.every((line:any)=>decisions.some((source:any)=>{
  const consent=source.customerAuthorisation
  return source.estimateId===(line.sourceEstimateId??snapshot.estimateId)&&source.revision===(line.sourceRevision??snapshot.estimateRevision)&&consent?.revision===source.revision&&consent.lineIds?.includes(line.id)
 }))) return null
 const authorizations=decisions.map(({estimateId,revision,customerAuthorisation}:Row)=>authorizationEvidence(s,invoice.jobId,estimateId,revision,customerAuthorisation))
 if(authorizations.some(evidence=>!evidence))return null

 const {customer,totals}=snapshot,{comparison,mileage,delegate,settlement}=handover
 const signedBy=(signoff:any)=>[`${signoff.by.name} · ${signoff.at} · Sign-off ${signoff.id}`,signoff.qualification,signoff.note]
 const content=[
  `Invoice ${snapshot.number} · revision ${snapshot.revision} · USD`,
  `Invoice ID ${snapshot.id} · Repair ID ${snapshot.jobId}`,
  `Customer: ${customer.customerName} · ${customer.customerEmail??''}`,
  `Asset: ${customer.label} · ${customer.identifier}`,
  `Invoice approved by ${snapshot.approval.by.name} · ${snapshot.approval.at}`,
  ...snapshot.lines.flatMap((line:any)=>[
   ...lineAmount(line),
   `Estimate ${line.sourceEstimateId??snapshot.estimateId} · revision ${line.sourceRevision??snapshot.estimateRevision} · line ${line.id}`,
  ]),
  total(totals),
  '', 'Customer authorization',
  ...authorizations.flat(),
  '', 'Quality sign-off', 'Technician', ...signedBy(technician),
  `Independent reviewer · ${reviewer.safetyDecision} to release`, ...signedBy(reviewer),
  `Checks and work fingerprint: ${reviewer.fingerprint}`,
  '', `Handover receipt ${handover.id}`, handover.label,
  `Collected by ${handover.collectorName} · recorded by ${handover.by.name} · ${handover.at}`,
  `Staff collector check: ${handover.identityEvidence}`,
  ...(delegate?[`Delegate ${delegate.delegateName} authorized by ${delegate.customerName} · ${delegate.at}`,delegate.consent,delegate.evidence]:[]),
  ...(mileage?[`Out reading: ${mileage.value} ${mileage.unit} · ${mileage.observedAt}`]:[]),
  ...comparison.returned.map((item:any)=>`${item.label}: ${item.returnedQuantity} of ${item.quantity} returned · ${item.missingQuantity} missing`),
  ...(comparison.discrepancy?[comparison.discrepancy]:[]),
  `Custody checklist acknowledged by ${comparison.signature.name} · ${comparison.signature.at}`,
  comparison.signature.consent,
  settlement.label,
  ...settlement.receipts.map((receipt:any)=>`Processor payment ${receipt.paymentIntentId} · ${money(receipt.amountCents)} USD · ${receipt.observedAt}`),
  ...(settlement.tender?.recordedCents?[`Staff-recorded tender at handover: ${money(settlement.tender.recordedCents)} USD`,
   ...settlement.tender.payments.map((payment:Row)=>`${payment.method}: ${money(payment.amountCents)} USD`)]:[]),
  ...(settlement.override?[`Owner release exception: ${settlement.override.reason} · ${settlement.override.by.name} · ${settlement.override.at}`]:[]),
  handover.warrantyAdvice,
 ].join('\n')
 return {handoverId:handover.id,content,hash:hash(content)}
}

function deadlineUtc(value:unknown) {
 if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)){
  const date=new Date(`${value}:00.000Z`)
  if(Number.isFinite(date.getTime())&&date.toISOString().slice(0,16)===value)return date.toISOString()
 }
 return fail('INPUT','Enter a valid response date and time in UTC.',null,400)
}

export const disputes:Handler=(c,command,p)=>{
 if(!disputeCommands.includes(command))return
 if(c.actor.role!=='owner'&&!(c.actor.role==='admin'&&c.actor.staffRole==='manager'))
  fail('FORBIDDEN','Only the owner or a delegated manager can manage chargeback evidence.',null,403)
 const invoice=disputeInvoice(c.s,p.invoiceId,c.actor.staffRole==='manager'?'shop':undefined)
 if(command==='stripe.disputeRecord'){
  const caseReference=text(p.caseReference,'processor case reference'),deadline=deadlineUtc(p.deadline)
  if(/[\r\n\t]/.test(caseReference))fail('INPUT','Enter a single-line processor case reference.',null,400)
  const existing=rows(c.s,'stripeDispute').find(r=>r.caseReference===caseReference)
  if(existing){
   if(existing.invoiceId===invoice.id&&existing.invoiceRevision===invoice.revision&&existing.deadline===deadline)return existing
   fail('DISPUTE_REFERENCE','This processor case reference is already recorded.')
  }
  const row=put(c.s,'stripeDispute',{jobId:invoice.jobId,invoiceId:invoice.id,invoiceRevision:invoice.revision,caseReference,deadline,by:who(c),at:c.now,approval:null})
  event(c,command,invoice.jobId,row.id,{invoiceId:invoice.id})
  return row
 }
 const dispute=disputeCase(c.s,invoice,p.disputeId)
 if(dispute.approval){
  if(p.handoverId!==dispute.approval.handoverId)fail('DISPUTE_SCOPE','Approve the documented handover for this exact repair and invoice.')
  if(dispute.approval.evidenceHash&&p.evidenceHash!==dispute.approval.evidenceHash)
   fail('DISPUTE_EVIDENCE_CHANGED','This case already has an approved packet. Download the saved copy.')
  return dispute
 }
 const evidence=packetEvidence(c.s,invoice)
 if(!evidence)fail('DISPUTE_EVIDENCE','Record the exact authorization, quality sign-off and documented handover before approval.')
 if(p.handoverId!==evidence.handoverId)fail('DISPUTE_SCOPE','Approve the documented handover for this exact repair and invoice.')
 expectVersion(dispute,p.version)
 if(p.evidenceHash!==evidence.hash)fail('DISPUTE_EVIDENCE_CHANGED','Review the current evidence before approving this packet.')
 const approved={by:who(c),at:c.now,handoverId:evidence.handoverId}
 const content=[
  'Mallet chargeback evidence packet',`Processor case: ${dispute.caseReference}`,`Response deadline: ${dispute.deadline}`,
  `Packet approved by ${approved.by.name} · ${approved.at}`,'',evidence.content,
 ].join('\n')
 const pdf=invoicePdf(content),pdfHash=hash(pdf)
 const row=bump(c.s,'stripeDispute',dispute,{approval:{...approved,content,contentHash:hash(content),evidenceHash:evidence.hash,pdfBase64:Buffer.from(pdf).toString('base64'),pdfHash}})
 event(c,command,invoice.jobId,row.id,{invoiceId:invoice.id,handoverId:approved.handoverId,pdfHash})
 return row
}
