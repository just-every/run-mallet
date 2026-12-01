import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {insist,whole,actor} from './finance-values.mjs'
export async function validateStripe({get,each}){
 const references=new Set(),manager=by=>actor(by,['owner'])||(actor(by,['admin'])&&by.staffRole==='manager')
 for await(const dispute of each('stripeDispute')){
  const invoice=await get('invoice',dispute.invoiceId)
  insist(invoice.jobId===dispute.jobId&&invoice.revision===dispute.invoiceRevision&&['approved','exported'].includes(invoice.status)&&manager(dispute.by)&&Number.isFinite(Date.parse(dispute.at)),'stripe_dispute_invoice')
  const ref=dispute.caseReference,deadline=new Date(dispute.deadline)
  insist(typeof ref==='string'&&ref===ref.trim()&&ref.length>0&&ref.length<=200&&!/[\u0000-\u001f]/.test(ref)&&!references.has(ref)&&typeof dispute.deadline==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(dispute.deadline)&&Number.isFinite(deadline.getTime())&&deadline.toISOString()===dispute.deadline,'stripe_dispute_case')
  references.add(ref)
  if(dispute.approval===null){insist(dispute.version===1,'stripe_dispute_version');continue}
  const approved=dispute.approval
  insist(dispute.version===2&&approved&&manager(approved.by)&&Number.isFinite(Date.parse(approved.at))&&typeof approved.pdfBase64==='string','stripe_dispute_approval')
  const handover=await get('handover',approved.handoverId)
  const {value:flow}=await each('flow','jobId',dispute.jobId).next()
  insist(flow?.collection?.handoverId===handover.id&&handover.jobId===dispute.jobId&&handover.invoiceId===invoice.id&&handover.invoice?.id===invoice.id&&handover.invoice.jobId===dispute.jobId&&handover.invoice.revision===invoice.revision,'stripe_dispute_handover')
  const pdf=Buffer.from(approved.pdfBase64,'base64')
  insist(pdf.toString('base64')===approved.pdfBase64&&pdf.subarray(0,8).toString()==='%PDF-1.4'&&createHash('sha256').update(pdf).digest('hex')===approved.pdfHash,'stripe_dispute_pdf')
  // Cases approved before the text-copy release keep their original PDF.
  if('content' in approved||'contentHash' in approved||'evidenceHash' in approved){
   const prefix=['Mallet chargeback evidence packet',`Processor case: ${ref}`,`Response deadline: ${dispute.deadline}`,
    `Packet approved by ${approved.by.name} · ${approved.at}`,'',''].join('\n')
   insist(typeof approved.content==='string'&&approved.content.startsWith(prefix)&&
    createHash('sha256').update(approved.content).digest('hex')===approved.contentHash&&
    createHash('sha256').update(approved.content.slice(prefix.length)).digest('hex')===approved.evidenceHash,'stripe_dispute_content')
  }
 }
 const eventIds=new Set(),operations=new Set()
 for await(const account of each('stripeConnection'))insist(whole(account.sequence,1)&&typeof account.accountId==='string'&&account.currency==='usd'&&typeof account.livemode==='boolean'&&actor(account.by,['owner']),'stripe_connection')
 for await(const checkout of each('stripeCheckout')){
  const invoice=await get('invoice',checkout.invoiceId),account=await get('stripeConnection',checkout.connectionId)
  insist(invoice.jobId===checkout.jobId&&invoice.revision===checkout.invoiceRevision&&invoice.totals.totalCents===checkout.invoiceTotalCents&&whole(checkout.amountCents,1)&&checkout.amountCents<=invoice.totals.totalCents&&checkout.accountId===account.accountId&&checkout.livemode===account.livemode&&['card','us_bank_account','card_present'].includes(checkout.method)&&['claiming','open','uncertain','processing','paid','expired','failed'].includes(checkout.status)&&actor(checkout.by,['owner']),'stripe_checkout')
  insist(typeof checkout.operationId==='string'&&!operations.has(checkout.operationId),'stripe_operation');operations.add(checkout.operationId)
 }
 const returnEvents=new Set(),returnSequences=new Set()
 for await(const observation of each('stripeReturn')){
  const checkout=await get('stripeCheckout',observation.checkoutId),payment=await get('payment',observation.paymentId),account=await get('stripeConnection',observation.connectionId),key=observation.accountId+':'+observation.eventId
  insist(checkout.method==='us_bank_account'&&checkout.invoiceId===observation.invoiceId&&checkout.jobId===observation.jobId&&checkout.paymentIntentId===observation.paymentIntentId&&payment.invoiceId===checkout.invoiceId&&payment.receipt?.paymentIntentId===checkout.paymentIntentId&&payment.verified===true&&account.accountId===observation.accountId&&checkout.accountId===observation.accountId&&checkout.livemode===observation.livemode&&observation.currency==='usd'&&whole(observation.sequence,1)&&!returnSequences.has(observation.sequence)&&!returnEvents.has(key)&&whole(observation.disputedCents,1)&&whole(observation.returnedCents)&&actor(observation.by,['owner'])&&Array.isArray(observation.balanceTransactions),'stripe_return')
  returnSequences.add(observation.sequence);returnEvents.add(key)
  let principal=0;const transactionIds=new Set()
  for(const bt of observation.balanceTransactions){insist(typeof bt.id==='string'&&!transactionIds.has(bt.id)&&(bt.source===null||bt.source===observation.disputeId)&&bt.currency==='usd'&&Number.isSafeInteger(bt.amount)&&Number.isSafeInteger(bt.fee)&&Number.isSafeInteger(bt.net)&&bt.amount-bt.fee===bt.net,'stripe_return_movement');transactionIds.add(bt.id);principal+=bt.amount;insist(Number.isSafeInteger(principal),'stripe_return_sum')}
  insist(observation.returnedCents===Math.min(observation.disputedCents,payment.amountCents,Math.max(0,-principal)),'stripe_return_principal')
 }
 const readerOperations=new Set()
 for await(const action of each('stripeReaderAction')){
  const checkout=await get('stripeCheckout',action.checkoutId),account=await get('stripeConnection',action.connectionId),key=action.checkoutId+':'+action.kind
  insist(checkout.method==='card_present'&&checkout.invoiceId===action.invoiceId&&checkout.jobId===action.jobId&&checkout.paymentIntentId===action.paymentIntentId&&account.accountId===action.accountId&&checkout.accountId===action.accountId&&checkout.livemode===action.livemode&&['process','cancel_reader','cancel_intent'].includes(action.kind)&&['claiming','in_progress','succeeded','failed','uncertain','canceled','cleared'].includes(action.status)&&typeof action.readerId==='string'&&actor(action.by,['owner'])&&!readerOperations.has(key),'stripe_reader_action');readerOperations.add(key)
 }
 for await(const event of each('stripeEvent')){
  const checkout=await get('stripeCheckout',event.checkoutId),key=event.accountId+':'+event.eventId
  insist(checkout.invoiceId===event.invoiceId&&checkout.jobId===event.jobId&&checkout.accountId===event.accountId&&typeof event.eventId==='string'&&!eventIds.has(key)&&actor(event.by,['owner']),'stripe_event');eventIds.add(key)
  if(event.paymentId){const payment=await get('payment',event.paymentId);insist(payment.invoiceId===event.invoiceId&&payment.receipt?.paymentIntentId===event.paymentIntentId&&event.status==='succeeded','stripe_event_payment')}
 }
 for await(const settlement of each('stripeSettlement')){
  const payment=await get('payment',settlement.paymentId)
  insist(settlement.invoiceId===payment.invoiceId&&settlement.jobId===payment.jobId&&settlement.currency==='usd'&&settlement.grossCents===payment.amountCents&&whole(settlement.feeCents)&&whole(settlement.netCents)&&settlement.grossCents-settlement.feeCents===settlement.netCents&&actor(settlement.by,['owner']),'stripe_settlement')
 }
}
