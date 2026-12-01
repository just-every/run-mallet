import assert from 'node:assert/strict'
import {archive,restore,installation} from '../harness.mjs'
import {profitabilityFixture,profitPath} from './profitability-journey.mjs'
import {qualityReady} from './quality-ready.mjs'
import {noChargeWork,openInput,termsInput} from './warranty-journey.mjs'

export async function warrantyLaborJourney(h){
 const {original,invoice,query,advisor}=await profitabilityFixture(h)
 await h.command('payment.record',{invoiceId:invoice.id,version:invoice.version,method:'cash',amountCents:invoice.totals.totalCents,reference:'labor-customer-tender',evidence:'Cash counted for original repair'})
 const terms=await h.command('warranty.terms',termsInput(invoice))
 let w=await h.command('warranty.open',await openInput(h,{job:original},terms))
 const warranty=()=>({warrantyId:w.id,version:w.version})
 w=await h.command('warranty.decide',{...warranty(),outcome:'covered',responsibility:'supplier',reason:'Supplier pad failure within coverage'})
 let rework=await noChargeWork(h,w)
 for(const actual of rework.actuals)w=await h.command('warranty.cost',{...warranty(),actualId:actual.id,amountCents:actual.kind==='labor'?2000:1500,evidence:'Recorded no-charge rework cost'})
 await qualityReady(h,rework)
 rework=await h.command('job.complete',{jobId:rework.id,version:rework.version})
 const noCharge=await h.command('invoice.prepare',{jobId:rework.id,version:rework.version})
 await h.command('invoice.approve',{invoiceId:noCharge.id,version:noCharge.version})
 const acceptClaim=async(reference,claimant,amountCents)=>{
  w=await h.command('warranty.claim',{...warranty(),claimant,reference,amountCents,evidence:'Approved external claim record'})
  const claimId=w.claims.at(-1).id
  for(const status of ['submitted','accepted'])w=await h.command('warranty.claimOutcome',{...warranty(),claimId,status,evidence:'Supplier '+status+' evidence'})
  return claimId
 }
 const claimId=await acceptClaim('CLAIM-LABOR-1','Cedar Parts',2000)
 const otherClaimId=await acceptClaim('CLAIM-LABOR-2','CEDAR PARTS',1500)
 const claim=()=>({...warranty(),claimId})
 const current=async()=>{w=(await h.state()).records.warranty.find(row=>row.id===w.id);return w.claims.find(c=>c.id===claimId)}
 const pagePath='/app/jobs/'+rework.id+'/warranty'
 const page=async(options={})=>{const response=await h.request(pagePath,options);assert.equal(response.status,200);return response.text()}
 const form=async(command,data,expectedStatus=303)=>{
  const response=await h.mf.dispatchFetch(h.origin+'/app/actions',{method:'POST',redirect:'manual',
   headers:{origin:h.origin,cookie:advisor.cookie,'content-type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({command,...claim(),jobId:rework.id,...data})})
  assert.equal(response.status,expectedStatus)
  if(expectedStatus===303)assert.equal(response.headers.get('location'),pagePath)
 }
 const margin=async(grossRework,adjusted,entries,source=h)=>{
  const report=await source.api(profitPath+query),repair=report.repairs.find(row=>row.jobId===rework.id)
  assert.equal(repair.realized.grossProfitCents,grossRework)
  assert.equal(report.repairs.find(row=>row.jobId===original.id).realized.grossProfitCents,23000)
  assert.equal(report.warrantyAdjusted.find(row=>row.jobId===original.id).grossProfitCents,adjusted)
  assert.equal(report.realized.grossProfitCents,adjusted)
  const payments=repair.costEvents.filter(e=>e.kind==='warranty-labor-remittance')
  assert.deepEqual(payments.map(e=>[e.detail.remittanceReference,e.amountCents]),entries)
  assert.ok(payments.every(e=>e.detail.claimId===claimId&&e.detail.claimReference==='CLAIM-LABOR-1'))
  assert.equal(new Set(payments.map(e=>e.sourceId)).size,entries.length)
 }
 const approval={approvedHours:1.25,rateCents:1202,evidence:'Supplier authorized 1.25 labor hours'}
 const payment={reference:'REMIT-1:1',amountCents:1000,evidence:'Supplier remittance paid $10 for labor'}
 await h.command('warranty.laborRemit',{...claim(),...payment},{status:409})
 await h.command('warranty.laborApprove',{...claim(),...approval,approvedHours:1.2345},{status:400})
 const tech=await h.person('labor-tech@example.test')
 for(const options of [{as:'',status:401},{as:tech.cookie,status:403}]){
  await h.command('warranty.laborApprove',{...claim(),...approval},options)
  await h.command('warranty.laborRemit',{...claim(),...payment},options)
 }
 await h.command('warranty.laborRemit',{...claim(),...payment},{headers:{origin:'https://another-workshop.example.test'},status:403})
 assert.match(await page({as:advisor.cookie}),/Record labor approval/)
 await form('warranty.laborApprove',{approvedHours:approval.approvedHours,rateUsd:'12.02',evidence:approval.evidence})
 assert.equal((await current()).laborApproval.allowedCents,1503,'Approved fractional hours round half up')
 await h.command('warranty.laborApprove',{...claim(),...approval,claimId:otherClaimId})
 await current()
 await margin(-3500,19500,[])
 assert.match(await page(),/1\.25 h × \$12\.02\/h = \$15\.03/)
 const paymentForm={reference:payment.reference,evidence:payment.evidence}
 await form('warranty.laborRemit',{...paymentForm,amountUsd:'10.001'},400)
 const stalePayment={...claim(),...payment}
 await form('warranty.laborRemit',{...paymentForm,amountUsd:'10.00'})
 await current()
 assert.match(await page(),/Labor shortfall \$5\.03/)
 assert.match(await page(),/Warranty margin on recorded costs <strong>-\$25\.00/)
 assert.match(await page(),/Review original repair margin after comeback/)
 await margin(-2500,20500,[[payment.reference,-1000]])
 const afterPayment=await h.state()
 assert.equal((await h.command('warranty.laborRemit',stalePayment,{status:409})).error,'VERSION')
 for(const input of [{...claim(),...payment},{...claim(),...payment,claimId:otherClaimId,reference:'  remit-1:1  ',amountCents:999}]){
  assert.equal((await h.command('warranty.laborRemit',input,{status:409})).error,'WARRANTY_REMITTANCE_REPLAY')
 }
 await h.command('warranty.claimOutcome',{...claim(),status:'credited',creditCents:1000,evidence:'Same payment'},{status:409})
 assert.deepEqual(await h.state(),afterPayment,'Retries and duplicate payment paths leave all records and revisions untouched')
 await margin(-2500,20500,[[payment.reference,-1000]])
 const adjustment={reference:'ADJ-1:1',amountCents:503,evidence:'Supplier paid the outstanding $5.03'}
 await form('warranty.laborRemit',{reference:adjustment.reference,amountUsd:'5.03',evidence:adjustment.evidence})
 const settled=await current()
 assert.match(await page(),/Labor payment matched/)
 assert.match(await page(),/Warranty margin on recorded costs <strong>-\$19\.97/)
 const entries=[[payment.reference,-1000],[adjustment.reference,-503]]
 await margin(-1997,21003,entries)
 const overpayment={reference:'EXTRA-1:1',amountUsd:'2.00',evidence:'Supplier paid one extra line'}
 await form('warranty.laborRemit',overpayment)
 await current()
 assert.match(await page(),/Labor overpayment \$2\.00/)
 await margin(-1797,21203,[...entries,[overpayment.reference,-200]])
 const deduction={reference:'DEDUCT-1:1',amountUsd:'-2.00',evidence:'Supplier deducted the extra line'}
 const beforeDeduction=await h.state()
 await form('warranty.laborRemit',{...deduction,amountUsd:'-17.04'},409)
 await form('warranty.laborRemit',{...deduction,amountUsd:'0.00'},400)
 assert.deepEqual(await h.state(),beforeDeduction)
 await form('warranty.laborRemit',deduction)
 const corrected=await current()
 assert.deepEqual(corrected.laborRemittances.slice(0,2),settled.laborRemittances)
 assert.match(await page(),/Labor payment matched/)
 const finalEntries=[...entries,[overpayment.reference,-200],[deduction.reference,200]]
 await margin(-1997,21003,finalEntries)
 const currentState=await h.state()
 await form('warranty.laborRemit',deduction,409)
 assert.deepEqual(await h.state(),currentState,'Repeating a supplier deduction leaves the ledger untouched')
 const originalDate=original.createdAt.slice(0,10)
 const reportPage='/app/reports/profitability?from='+originalDate+'&to='+originalDate
 assert.ok((await page()).includes('href="'+reportPage.replace('&','&amp;')+'#profit-'+original.id+'"'))
 const reportResponse=await h.request(reportPage)
 assert.equal(reportResponse.status,200)
 const reportHtml=await reportResponse.text()
 assert.ok(reportHtml.includes('id="profit-'+original.id+'"'))
 assert.match(reportHtml,/After linked comeback net cost: <strong>\$210\.03<\/strong>/)
 assert.deepEqual((await h.state()).records.invoice.find(row=>row.id===invoice.id),invoice)
 const fresh=await installation({bindings:{OWNER_EMAIL:'labor-recovery@example.test'}})
 try{
  await fresh.command('warranty.laborRemit',{...claim(),...payment},{status:404})
  assert.equal((await fresh.state()).records.warranty,undefined)
  await restore(fresh,await archive(h))
  const restored=await fresh.state()
  assert.deepEqual(restored.records.warranty,currentState.records.warranty)
  assert.deepEqual(restored.records.event.filter(e=>e.kind.startsWith('warranty.')),currentState.records.event.filter(e=>e.kind.startsWith('warranty.')))
  await margin(-1997,21003,finalEntries,fresh)
  await fresh.command('warranty.laborRemit',{...claim(),...payment},{as:advisor.cookie,status:401})
  assert.equal((await fresh.command('warranty.laborRemit',{...claim(),...payment},{status:409})).error,'WARRANTY_REMITTANCE_REPLAY')
 }finally{await fresh.close()}
}
