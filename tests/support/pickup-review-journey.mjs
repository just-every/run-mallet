import assert from 'node:assert/strict'
import {assetInput} from '../harness.mjs'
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

 await makePayment(1688,'synthetic-pickup-final-tender')
 const paid=review(await readPage(jobUrl))
 assert.match(paid,/Current balance due \$0\.00/)
 assert.doesNotMatch(paid,/Unpaid balance after pickup/)
 assert.match(paid,/Missing actual costs/)
}
