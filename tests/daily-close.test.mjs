import {test} from 'node:test'
import assert from 'node:assert/strict'
import {archive,installation,restore,run} from './harness.mjs'
import {coreFixture} from './support/cores-journey.mjs'
import {shopSetup} from './support/diagnosis-journey.mjs'
import {ArchiveVerifier,ContentVerifier,makePart} from '@runeditrun/rer/modules/portability/format'

const api='/api/mallet/reports/daily-close'
const page='/app/reports/daily-close'
const dayOf=(at,timeZone)=>new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at))
const form=(h,fields)=>h.mf.dispatchFetch(h.origin+'/app/actions',{method:'POST',redirect:'manual',
 headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields)})
const query=day=>'?'+new URLSearchParams({day})

async function changeArchiveCloseTotals([manifest,...lines]){
 const content=new ContentVerifier(manifest),integrity=new ArchiveVerifier(manifest),parts=[]
 for(const original of lines.filter(line=>line.kind==='part')){
  const items=structuredClone(original.items)
  for(const item of items)if(item.kind==='row'&&item.table==='mallet_records'&&item.row.kind==='dailyClose'){
   const row=JSON.parse(item.row.value)
   row.totals.netTenderCents++
   item.row.value=JSON.stringify(row)
  }
  const part=await makePart(original.index,items)
  parts.push(part);integrity.add(part);for(const item of items)content.add(item)
 }
 return [manifest,...parts,{...lines.at(-1),contentHash:content.digest(),archiveHash:integrity.digest()}]
}

test('REPORT-005: the owner closes a split tender day, reconciles native sources and downloads the original after a later correction',()=>run(async h=>{
 await shopSetup(h)
 const timeZone='Pacific/Kiritimati'
 await h.command('promise.timeZone',{settingsVersion:0,timeZone,reason:'Use the shop calendar'})
 const contact=await h.command('contact.save',{name:'Close payer',email:'close-payer@example.test',communication:'none'})
 const account=await h.command('customer.save',{name:'Close account',kind:'person',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'standard'})
 let asset=await h.command('asset.create',{customerName:account.name,label:'Ford Transit',identifier:'synthetic-mallet-close'})
 asset=await h.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:account.id,customerVersion:account.version,reason:'Payer assigned'})
 const deposit=await h.command('deposit.record',{accountId:account.id,method:'check',amountCents:5000,reference:'close-deposit',evidence:'Customer instructed advance deposit'})
 const {job,invoice,payment,input,item,bin,scans}=await coreFixture(h,{asset,tenderCents:12000})
 assert.equal(invoice.totals.totalCents,27500)
 const check=await h.command('payment.record',{invoiceId:invoice.id,version:invoice.version,method:'check',amountCents:11500,reference:'close-check',evidence:'Original paper check received'})
 const allocation=await h.command('deposit.allocate',{depositId:deposit.id,invoiceId:invoice.id,version:invoice.version,amountCents:4000,reference:'close-allocation',evidence:'Customer applied existing deposit',confirm:'allocate-deposit'})

 await h.command('stock.receive',{...scans,expectedQuantity:10,quantity:10,reference:'close-stock',reason:'Counted delivery'})
 const day=dayOf(payment.at,timeZone),selected=query(day)
 assert.equal((await h.api(api)).day,day)
 await h.api(api+'/snapshot'+selected,undefined,{status:404})
 const stale=await h.api(api+selected)
 const count=await h.command('stock.count',{...scans,mode:'cycle',quantity:8.5,reason:'Physical count found shortage'})
 assert.deepEqual((await h.api(api+selected)).preview.totals.stockVariances,[])
 const approved=await h.command('stock.approveCount',{countId:count.id,version:count.version,reason:'Confirmed shortage'})
 let core=await h.command('stock.coreOpen',input)
 core=await h.command('stock.coreReturn',{coreId:core.id,version:core.version,condition:'Old alternator received',evidence:'Counter received the core'})
 core=await h.command('stock.coreShip',{coreId:core.id,version:core.version,carrier:'Test carrier',tracking:'close-core-shipment',evidence:'Counter shipment receipt'})
 const supplierCredit=await h.command('stock.coreCredit',{coreId:core.id,reference:'close-core-credit',amountCents:3500,reason:'Core supplier allowance',evidence:'Supplier credit document'})
 const credit=await h.command('stock.coreCorrect',{coreId:core.id,version:core.version,paymentId:payment.id,reason:'Core returned',consentEvidence:'Customer instructed cash refund',confirm:'correct-core'})
 const pending=(await h.state()).records.refund[0]
 assert.equal((await h.api(api+selected)).preview.totals.refundCents,0,'An issued credit does not count as a tender refund')
 const refund=await h.command('stock.coreRefund',{coreId:core.id,refundVersion:pending.version,status:'refunded',reference:'close-cash-refund',evidence:'Original cash refunded',confirm:'record-refund'})

 const report=await h.api(api+selected),{totals,sources}=report.preview
 assert.equal(report.timeZone,timeZone)
 assert.deepEqual(totals,{
  paymentCents:23500,depositCents:5000,refundCents:5500,netTenderCents:23000,
  tenderByMethod:[
   {method:'cash',paymentCount:1,paymentCents:12000,depositCount:0,depositCents:0,refundCount:1,refundCents:5500,netTenderCents:6500},
   {method:'check',paymentCount:1,paymentCents:11500,depositCount:1,depositCents:5000,refundCount:0,refundCents:0,netTenderCents:16500}
  ],
  allocatedDepositCents:4000,allocatedAccountCreditCents:0,
  stockVariances:[{itemId:item.id,sku:item.sku,binId:bin.id,bin:bin.code,count:1,varianceMilli:-1500}],
  coreReturnCount:1,customerCoreCreditCents:5500,supplierCoreCreditCents:3500,supplierReturnCreditCents:0
 })
 assert.deepEqual(new Set(sources.map(source=>source.recordId)),new Set([payment.id,check.id,deposit.id,allocation.id,approved.id,core.id,credit.id,supplierCredit.id,refund.id]))
 assert.equal(sources.find(source=>source.recordId===allocation.id).depositId,deposit.id)
 assert.equal(sources.find(source=>source.recordId===allocation.id).accountId,account.id)
 assert.equal(sources.find(source=>source.recordId===refund.id).paymentId,payment.id)
 assert.equal(sources.find(source=>source.recordId===refund.id).creditNoteId,credit.id)
 assert.equal(sources.find(source=>source.recordId===supplierCredit.id).coreId,core.id)
 const stock=await h.api('/api/mallet/inventory'),variance=sources.find(source=>source.kind==='stock-variance')
 const movement=stock.movements.find(source=>source.id===variance.movementId)
 assert.equal(movement.source.id,approved.id)
 assert.equal(movement.deltaMilli,variance.countedMilli-variance.expectedMilli)
 assert.equal(movement.deltaMilli,totals.stockVariances[0].varianceMilli)

 assert.match(await (await h.request('/app/jobs')).text(),/href="\/app\/reports\/daily-close"/)
 const previewPage=await h.request(page+selected)
 assert.equal(previewPage.status,200)
 const html=await previewPage.text()
 assert.match(html,/Issue daily close/)
 assert.match(html,/\$230\.00 net/)
 assert.ok(html.includes('/app/inventory#count-'+approved.id))
 assert.ok(html.includes('/app/jobs/'+job.id+'#payment-'+payment.id))
 assert.ok(html.includes('/app/jobs/'+job.id+'#refund-'+refund.id))
 assert.ok(html.includes('/app/deposits?accountId='+account.id+'#deposit-'+deposit.id))
 const repair=await (await h.request('/app/jobs/'+job.id)).text()
 assert.ok(repair.includes('id="payment-'+payment.id+'"'))
 assert.ok(repair.includes('id="refund-'+refund.id+'"'))
 await h.command('dailyClose.issue',{day,version:stale.version,confirm:'issue-close'},{status:409})
 const staleForm=await form(h,{command:'dailyClose.issue',day,version:String(stale.version),confirm:'issue-close'})
 assert.equal(staleForm.status,409)
 assert.ok((await staleForm.text()).includes(`href="${page+selected}">Return to the daily close`))
 const issuedForm=await form(h,{command:'dailyClose.issue',day,version:String(report.version),confirm:'issue-close'})
 assert.equal(issuedForm.status,303)
 assert.equal(issuedForm.headers.get('location'),page+selected)
 const download=await h.request(api+'/snapshot'+selected)
 assert.equal(download.status,200)
 assert.equal(download.headers.get('content-disposition'),`attachment; filename="mallet-daily-close-${day}.json"`)
 assert.equal(download.headers.get('cache-control'),'no-store')
 const original=await download.text(),issued=JSON.parse(original)
 assert.deepEqual(issued.sources,sources)
 assert.deepEqual(issued.totals,totals)
 assert.equal((await h.command('dailyClose.issue',{day,version:stale.version,confirm:'issue-close'})).id,issued.id)

 await h.setClock('2026-12-01T19:35:00.000Z')
 const current=(await h.state()).records.deposit.find(record=>record.id===deposit.id)
 const returnedDeposit=await h.command('deposit.refund',{depositId:deposit.id,version:current.version,amountCents:1000,reference:'close-late-deposit-refund',evidence:'Unused amount returned by original tender',confirm:'record-deposit-refund'})
 const recorded=await h.api(api+selected)
 assert.deepEqual(recorded.issued,issued)
 assert.equal(recorded.preview,null)
 assert.deepEqual(recorded.corrections,[])
 const [source]=recorded.correctionOptions
 assert.equal(source.kind,'deposit-refund')
 assert.equal(source.recordId,deposit.id)
 assert.equal(source.amountCents,1000)
 assert.ok(Date.parse(source.at)>=Date.parse(issued.issuedAt))
 assert.equal(returnedDeposit.balance.refundedCents,1000)
 const reason='Unused deposit was refunded after the close was issued'
 const correctionForm=await form(h,{command:'dailyClose.correct',day,sourceKey:source.key,reason})
 assert.equal(correctionForm.status,303)
 assert.equal(correctionForm.headers.get('location'),page+selected+'#close-corrections')
 const after=await h.api(api+selected)
 assert.deepEqual(after.issued,issued)
 assert.deepEqual(after.correctionOptions,[])
 assert.equal(after.corrections.length,1)
 assert.deepEqual(after.corrections[0].source,source)
 assert.equal(after.corrections[0].reason,reason)
 assert.equal(after.corrections[0].closeId,issued.id)
 const repeat=await h.command('dailyClose.correct',{day,sourceKey:source.key,reason})
 assert.equal(repeat.id,after.corrections[0].id)
 await h.command('dailyClose.correct',{day,sourceKey:source.key,reason:'Change an issued correction'},{status:409})
 await h.command('dailyClose.correct',{day,sourceKey:'payment:'+payment.id,reason:'Duplicate tender'},{status:409})
 const issuedPage=await (await h.request(page+selected)).text()
 assert.match(issuedPage,/Download issued snapshot/)
 assert.ok(issuedPage.includes(reason))
 assert.ok(issuedPage.includes('/app/deposits?accountId='+account.id+'#'+encodeURIComponent(source.key)))
 assert.ok((await (await h.request('/app/deposits?accountId='+account.id)).text()).includes(`id="${source.key}"`))
 assert.equal(await (await h.request(api+'/snapshot'+selected)).text(),original)

 const customer=await h.command('customer.export',{customerId:account.id})
 assert.deepEqual(customer.records.dailyClose[0].sources,sources.filter(entry=>entry.kind!=='stock-variance'))
 assert.equal(customer.records.dailyClose[0].totals,undefined)
 assert.deepEqual(customer.records.dailyCloseCorrection,after.corrections)
 const unrelatedContact=await h.command('contact.save',{name:'Unrelated payer',communication:'none'})
 const unrelated=await h.command('customer.save',{name:'Unrelated account',kind:'person',contactIds:[unrelatedContact.id],payerId:unrelatedContact.id,billingContactId:unrelatedContact.id,taxStatus:'standard'})
 const unrelatedExport=await h.command('customer.export',{customerId:unrelated.id})
 assert.equal(unrelatedExport.records.dailyClose,undefined)
 assert.equal(unrelatedExport.records.dailyCloseCorrection,undefined)

 const nextClock=new Date(Date.parse(issued.issuedAt)+864e5).toISOString(),nextDay=dayOf(nextClock,timeZone)
 const backup=await archive(h),invalid=await installation({clock:nextClock})
 try {
  const refused=await restore(invalid,await changeArchiveCloseTotals(backup),{status:409})
  assert.equal(refused.error,'mallet_graph:daily_close_totals')
  assert.equal((await invalid.state()).records.dailyClose,undefined)
 } finally {await invalid.close()}
 const fresh=await installation({clock:nextClock})
 try {
  await restore(fresh,backup)
  assert.equal(await (await fresh.request(api+'/snapshot'+selected)).text(),original)
  assert.deepEqual((await fresh.api(api+selected)).corrections,after.corrections)
  await fresh.api(api+selected,undefined,{as:h.owner,status:401})

  const recount=await fresh.command('stock.count',{...scans,mode:'cycle',quantity:9,reason:'Found an overlooked half unit'})
  const adjustment=await fresh.command('stock.approveCount',{countId:recount.id,version:recount.version,reason:'Confirmed in next-day recount'})
  const review=await fresh.api(api+selected+'&sourceDay='+nextDay),later=review.correctionOptions[0]
  assert.equal(review.sourceDay,nextDay)
  assert.equal(later.recordId,adjustment.id)
  assert.equal(later.varianceMilli,500)
  const correction=await fresh.command('dailyClose.correct',{day,sourceKey:later.key,reason:'Recount explains yesterday’s shortage'})
  assert.deepEqual(correction.source,later)
  assert.deepEqual((await fresh.api(api+query(nextDay))).preview.sources,[later])
  assert.equal(await (await fresh.request(api+'/snapshot'+selected)).text(),original)
 } finally {await fresh.close()}
},{clock:'2026-12-01T19:30:00.000Z'}))

test('REPORT-005: the close uses shop-local days and requires native owner authority',()=>run(async h=>{
 await shopSetup(h)
 await h.command('promise.timeZone',{settingsVersion:0,timeZone:'Pacific/Kiritimati',reason:'Use the installation day'})
 const report=await h.api(api)
 assert.equal(report.day,'2026-12-02')
 assert.deepEqual(report.preview.sources,[])
 const version=report.version,day=report.day
 const issue={day,version,confirm:'issue-close'}
 const admin=await h.person('close-advisor@example.test','admin'),member=await h.person('close-technician@example.test')
 for(const suffix of ['', '/snapshot'])await h.api(api+suffix+query(day),undefined,{as:'',status:401})
 assert.equal((await h.request(page+query(day),{as:''})).status,303)
 await h.command('dailyClose.issue',issue,{as:'',status:401})
 for(const {cookie} of [admin,member]){
  await h.api(api+query(day),undefined,{as:cookie,status:403})
  await h.api(api+'/snapshot'+query(day),undefined,{as:cookie,status:403})
  assert.equal((await h.request(page+query(day),{as:cookie})).status,403)
  await h.command('dailyClose.issue',issue,{as:cookie,status:403})
  await h.command('dailyClose.correct',{day,sourceKey:'anything',reason:'unauthorized'},{as:cookie,status:403})
 }
 for(const invalid of ['?day=2026-99-01','?day=2026-02-30','?day=2026-12-01&day=2026-12-02','?location=anywhere'])
  await h.api(api+invalid,undefined,{status:400})
 await h.api(api+query(day),undefined,{headers:{'sec-fetch-site':'cross-site'},status:403})
 await h.api(api+query(day),{}, {status:405})
 const refreshed=await h.api(api)
 await h.command('dailyClose.issue',{...issue,day:'2026-12-03',version:refreshed.version},{status:400})
 const contact=await h.command('contact.save',{name:'Paper check payer',communication:'none'})
 const account=await h.command('customer.save',{name:'Paper check account',kind:'person',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'standard'})
 const deposit=await h.command('deposit.record',{accountId:account.id,method:'check',amountCents:1000,reference:'zone-deposit',evidence:'Observed received check'})
 const preview=await h.api(api)
 assert.equal(preview.preview.totals.depositCents,1000)
 const issued=await h.command('dailyClose.issue',{...issue,version:preview.version})
 await h.command('promise.timeZone',{settingsVersion:1,timeZone:'UTC',reason:'Shop hours changed'})
 const utc=await h.api(api)
 assert.equal(utc.day,'2026-12-01')
 assert.deepEqual(utc.preview.sources,[],'Changing zones must never count a source in two issued closes')
 assert.equal((await h.command('dailyClose.issue',{...issue,day:utc.day,version:utc.version})).totals.depositCents,0)
 const prior=await h.api(api+query(day))
 assert.equal(prior.timeZone,'Pacific/Kiritimati')
 assert.deepEqual(prior.issued,issued)
 assert.equal(prior.issued.sources[0].recordId,deposit.id)
 const records=(await h.state({as:admin.cookie})).records
 assert.equal(records.dailyClose,undefined)
 assert.equal(records.dailyCloseCorrection,undefined)
},{clock:'2026-12-01T19:30:00.000Z'}))
