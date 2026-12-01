import assert from 'node:assert/strict'
import {archive,assetInput,restore,run} from '../harness.mjs'
import {handoverInput} from './handover-input.mjs'
import {readyInvoice} from './return-journey.mjs'
import {shopSetup} from './diagnosis-journey.mjs'

export async function pickupReviewJourney(h){
 await shopSetup(h)
 const {job,invoice}=await readyInvoice(h)
 const jobUrl='/app/jobs/'+job.id
 const makePayment=(amountCents,reference)=>h.command('payment.record',{
  invoiceId:invoice.id,version:invoice.version,method:'cash',amountCents,reference,evidence:'Staff counted cash at the counter'
 })
 const readPage=async(path,options)=>{
  const response=await h.request(path,options)
  assert.equal(response.status,200,response.headers.get('location')??path)
  return response.text()
 }
 const review=page=>page.match(/<section id="pickup-review"[\s\S]*?<\/section>/)?.[0]
 const payment=await makePayment(1000,'synthetic-pickup-partial-tender')
 assert.equal(invoice.totals.totalCents,2688)
 assert.equal(review(await readPage(jobUrl+'?pickupCost=12.34')),undefined,'A completed invoice alone does not record pickup')

 const pickup=await h.command('flow.collect',await handoverInput(h,job.id,job.asset.customerName))
 const advisor=await h.person('pickup-advisor@example.test','admin')
 const otherAsset=await h.command('asset.create',assetInput('other-pickup'))
 const other=await readyInvoice(h,{asset:otherAsset})
 await h.command('payment.record',{invoiceId:other.invoice.id,version:other.invoice.version,method:'cash',amountCents:500,reference:'synthetic-unrelated-tender',evidence:'Cash for another repair'})

 const before=await h.state()
 const card=review(await readPage(jobUrl))
 assert.match(card,/Pickup payment and cost review/)
 assert.match(card,/Unpaid balance after pickup/)
 assert.match(card,/Current balance due \$16\.88/)
 assert.match(card,/Missing actual costs/)
 assert.ok(card.includes('Uncosted part actual '+job.actuals[0].id))
 assert.match(card,/<dt>Recorded margin<\/dt><dd>Unavailable<\/dd>/)

 const formAction=card.match(/<form method="get" action="([^"]+)"/)[1]
 const fieldName=card.match(/<input name="([^"]+)" type="number"/)[1]
 const previewUrl=new URL(formAction,h.origin)
 previewUrl.searchParams.set(fieldName,'12.34')
 const preview=review(await readPage(previewUrl.pathname+previewUrl.search))
 assert.match(preview,/<dt>Pretax sales after credits<\/dt><dd>\$25\.00<\/dd>/)
 assert.match(preview,/<dt>Projected gross profit<\/dt><dd>\$12\.66<\/dd>/)
 assert.match(preview,/<dt>Projected margin<\/dt><dd>50\.64%<\/dd>/)
 assert.match(preview,/Current balance due \$16\.88/)
 const invalid=review(await readPage(jobUrl+'?pickupCost=12.345'))
 assert.match(invalid,/role="alert"/)
 assert.doesNotMatch(invalid,/Projected margin/)
 assert.equal(review(await readPage(jobUrl+'?pickupCost=12.34',{as:advisor.cookie})),undefined)
 assert.equal((await h.request(jobUrl+'?pickupCost=12.34',{as:''})).status,303)

 const handoverLink='/app/handovers/'+pickup.collection.handoverId+'/print'
 const invoiceLink='/app/invoices/'+invoice.id
 const booked=job.createdAt.slice(0,10),profitLink='/app/reports/profitability?from='+booked+'&to='+booked
 assert.ok(card.includes('href="'+handoverLink+'"'))
 assert.ok(card.includes('href="'+invoiceLink+'#invoice-payments"'))
 assert.ok(card.includes('href="'+profitLink.replace('&','&amp;')+'#profit-'+job.id+'"'))
 assert.match(await readPage(handoverLink),/Owner exception/)
 const paymentSources=await readPage(invoiceLink)
 assert.ok(paymentSources.includes(payment.reference))
 assert.doesNotMatch(paymentSources,/synthetic-unrelated-tender/)
 assert.ok((await readPage(profitLink)).includes('id="profit-'+job.id+'"'))
 assert.deepEqual((await h.state()).records,before.records,'Review and preview leave invoice, payment and other records intact')

 const paidPayment=await makePayment(1688,'synthetic-pickup-final-tender')
 const paid=review(await readPage(jobUrl))
 assert.match(paid,/Current balance due \$0\.00/)
 assert.doesNotMatch(paid,/Unpaid balance after pickup/)
 assert.match(paid,/Missing actual costs/)

 // A pre-handover collection and invoice stored the estimate source on the invoice header.
 const legacyFlow=await h.command('flow.collect',await handoverInput(h,other.job.id,other.job.asset.customerName))
 const legacyInvoice=structuredClone(other.invoice)
 delete legacyInvoice.sources
 for(const line of legacyInvoice.lines){
  delete line.sourceEstimateId
  delete line.sourceRevision
 }
 const receiptId=legacyFlow.collection.handoverId
 delete legacyFlow.collection.handoverId
 legacyFlow.collection.label='Collection recorded by staff. Mallet did not record or verify payment, keys or the collector’s identity.'
 const db=await h.mf.getD1Database('DB')
 await db.batch([
  db.prepare("UPDATE mallet_records SET value=? WHERE kind='invoice' AND id=?").bind(JSON.stringify(legacyInvoice),legacyInvoice.id),
  db.prepare("UPDATE mallet_records SET value=? WHERE kind='flow' AND id=?").bind(JSON.stringify(legacyFlow),legacyFlow.id),
  db.prepare("DELETE FROM mallet_records WHERE kind='handover' AND id=?").bind(receiptId)
 ])
 const backup=await archive(h)
 await run(async fresh=>{
  const legacyPath='/app/jobs/'+other.job.id
  const setup=await fresh.mf.dispatchFetch(fresh.origin+'/setup',{method:'POST',redirect:'manual',headers:{origin:fresh.origin,cookie:fresh.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'})
  assert.equal(setup.status,303)
  for(const path of [jobUrl,legacyPath,invoiceLink,handoverLink]){
   assert.equal((await fresh.request(path)).status,404,'Another installation cannot open source records')
   assert.equal((await fresh.request(path,{as:h.owner})).status,303,'Source cookies grant no destination authority')
  }
  await restore(fresh,backup)
  const restored=(await fresh.state()).records
  assert.deepEqual(restored.invoice.find(i=>i.id===legacyInvoice.id),legacyInvoice)
  assert.deepEqual(restored.flow.find(f=>f.id===legacyFlow.id),legacyFlow)
  assert.deepEqual(restored.payment,before.records.payment.concat(paidPayment).sort((a,b)=>a.id.localeCompare(b.id)))
  const response=await fresh.request(legacyPath+'?pickupCost=12.34')
  assert.equal(response.status,200)
  const legacyCard=review(await response.text())
  assert.match(legacyCard,/Historical collection/)
  assert.ok(legacyCard.includes('href="'+legacyPath+'/return"'))
  assert.match(legacyCard,/Current balance due \$21\.88/)
  assert.match(legacyCard,/<dt>Pretax sales after credits<\/dt><dd>\$25\.00<\/dd>/)
  assert.match(legacyCard,/<dt>Projected margin<\/dt><dd>50\.64%<\/dd>/)
  const legacyBooked=other.job.createdAt.slice(0,10)
  const legacyReport=await fresh.api('/api/mallet/reports/profitability?from='+legacyBooked+'&to='+legacyBooked)
  const legacyRepair=legacyReport.repairs.find(r=>r.jobId===other.job.id)
  assert.equal(legacyRepair.lines.find(l=>l.lineId===legacyInvoice.lines[0].id).realizedRevenueCents,2500)
  assert.deepEqual((await fresh.state()).records,restored,'Preview preserves restored records')
 },{bindings:{OWNER_EMAIL:'pickup-recovery@example.test'}})
}
