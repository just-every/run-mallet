import assert from 'node:assert/strict'
import {archive,installation,restore} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'
import {handoverInput} from './handover-input.mjs'
import {readyInvoice} from './return-journey.mjs'
import {portalSignIn} from './portal-journey.mjs'
import {creditAccountFixture,creditInput,creditInvoice,issueCredit} from './refunds-journey.mjs'

export async function checkReturnJourney(h){
 await shopSetup(h)
 const payer=await h.command('contact.save',{name:'Account payer',email:'payer@example.test',phone:'',communication:'none'})
 const account=await h.command('customer.save',{name:'Term account',kind:'business',contactIds:[payer.id],payerId:payer.id,billingContactId:payer.id,taxStatus:'standard'})
 const asset=await h.command('asset.create',{customerName:payer.name,label:'Account van',identifier:'check-return-van'})
 const linked=await h.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:account.id,customerVersion:account.version,reason:'Recorded the invoice payer account'})
 const advisor=await h.person('check-advisor@example.test','admin')
 const {job,invoice}=await readyInvoice(h,{asset:linked,reviewer:advisor})
 const other=await readyInvoice(h,{reviewer:advisor})
 const total=invoice.totals.totalCents
 const terms=await h.command('ar.terms',{accountId:account.id,version:account.version,days:30,limitCents:100000,active:true,consent:true,evidence:'Business agreed to net 30'})
 const assignment=await h.command('ar.invoice',{invoiceId:invoice.id,version:invoice.version,termsId:terms.id,evidence:'Applied the recorded account terms'})
 const asOf=new Date(Date.parse(assignment.dueOn)+45*86400000).toISOString().slice(0,10)
 const query=new URLSearchParams({accountId:account.id,asOf}),statementPath='/api/mallet/receivables?'+query,statementPage='/app/receivables?'+query
 const paymentPage='/app/jobs/'+job.id+'/return'
 const postForm=(command,fields,cookie=h.owner)=>h.mf.dispatchFetch(h.origin+'/app/actions',{
  method:'POST',redirect:'manual',headers:{origin:h.origin,cookie,'content-type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams({command,...fields})
 })
 assert.equal((await h.api(statementPath)).ageing['31–60'],total)
 assert.match(await (await h.request(paymentPage)).text(),/Record a paper check/)
 const today=new Date().toISOString().slice(0,10)
 const tender={jobId:job.id,invoiceId:invoice.id,version:invoice.version,invoiceRevision:invoice.revision,returnTo:'return',method:'check',reference:'pickup-check-0042',evidence:'Staff received the paper check at pickup',checkNumber:'0042',checkPayer:'Third-party payer',checkBank:'Example Bank',checkDate:today}
 await h.command('payment.record',{...tender,amountCents:total,checkBank:''},{status:400})
 const recorded=await postForm('payment.record',{...tender,amountUsd:(total/100).toFixed(2)})
 assert.equal(recorded.status,303)
 assert.equal(recorded.headers.get('location'),paymentPage)
 const payment=(await h.state()).records.payment.find(p=>p.invoiceId===invoice.id)
 assert.deepEqual(payment.check,{number:'0042',payer:'Third-party payer',bank:'Example Bank',date:today})
 assert.equal(payment.amountCents,total)
 assert.equal(payment.verified,false)
 assert.deepEqual(await h.command('payment.record',{...tender,amountCents:total}),payment)
 await h.command('payment.record',{...tender,amountCents:total,checkNumber:'0043'},{status:409})
 const release=await handoverInput(h,job.id,linked.customerName)
 const handover=await h.command('flow.collect',{...release,overrideId:''})
 const clearance=await h.command('tender.clearance',{sourceKind:'payment',sourceId:payment.id,observedOn:today,reference:'bank-entry-42',evidence:'Owner observed the bank entry before receiving the return notice'})
 const before=await h.state(),receipt=before.records.handover.find(r=>r.id===handover.collection.handoverId)
 assert.equal(receipt.settlement.tender.recordedCents,total)
 assert.match(receipt.settlement.label,/check not cleared/)
 const printPath='/app/handovers/'+receipt.id+'/print'
 const printContent=async()=>{
  const response=await h.request(printPath)
  assert.equal(response.status,200)
  const content=(await response.text()).match(/<section id="handover-receipt"[\s\S]*?<\/section>/)?.[0]
  assert.ok(content,'The printable handover receipt is present')
  return content
 }
 const printBefore=await printContent()
 const statementBefore=await h.api(statementPath)
 assert.equal(statementBefore.outstandingCents,0)
 assert.equal(statementBefore.ageing['31–60'],0)
 const pageBefore=await (await h.request(statementPage)).text()
 assert.match(pageBefore,/Check #0042.*Third-party payer.*Example Bank/)
 assert.match(pageBefore,/Record returned check/)

 const input={invoiceId:invoice.id,paymentId:payment.id,returnedOn:today,reason:'Bank returned the check for insufficient funds'}
 const login=await portalSignIn(h,payer.email,account.name)
 const billing=as=>h.api('/api/mallet/portal/billing',undefined,{as})
 assert.equal((await billing(login.cookie)).balanceCents,0)
 assert.equal((await h.command('tender.returnCheck',input,{as:advisor.cookie,status:403})).error,'FORBIDDEN')
 await h.command('tender.returnCheck',input,{as:'',status:401})
 assert.equal((await h.command('tender.returnCheck',{...input,invoiceId:other.invoice.id},{status:409})).error,'CHECK_RETURN_SOURCE')
 assert.equal((await h.command('tender.returnCheck',{...input,returnedOn:'2099-01-01'},{status:409})).error,'CHECK_RETURN_DATE')
 const form={...input,jobId:job.id,accountId:account.id,asOf,returnTo:'receivables'}
 const unconfirmedSession=await h.signInAs('owner@example.test')
 const beforeUnconfirmed=(await h.state()).records
 const unconfirmed=await postForm('tender.returnCheck',form,unconfirmedSession)
 assert.equal(unconfirmed.status,303)
 const confirmation=new URL(unconfirmed.headers.get('location'),h.origin)
 assert.equal(confirmation.pathname,'/app/security')
 assert.equal(confirmation.searchParams.get('returnTo'),statementPage+'#ar-'+invoice.id)
 assert.deepEqual((await h.state()).records,beforeUnconfirmed)
 const submissions=await Promise.all([postForm('tender.returnCheck',form),postForm('tender.returnCheck',form)])
 for(const response of submissions){
  assert.equal(response.status,303)
  assert.equal(response.headers.get('location'),statementPage+'#ar-'+invoice.id)
 }
 const after=await h.state(),returned=after.records.checkReturn[0]
 assert.equal(after.records.checkReturn.length,1)
 assert.equal(returned.paymentId,payment.id)
 assert.equal(returned.amountCents,total)
 assert.equal(returned.reason,input.reason)
 assert.equal(returned.returnedOn,today)
 assert.deepEqual(returned.by,before.actor)
 const replay=await postForm('tender.returnCheck',form)
 assert.equal(replay.status,303)
 assert.equal(replay.headers.get('location'),statementPage+'#ar-'+invoice.id)
 assert.equal((await h.command('tender.returnCheck',{...input,reason:'Altered reason'},{status:409})).error,'CHECK_RETURN_REPLAY')
 assert.deepEqual((await h.state()).records,after.records,'Replays preserve the single return, event and audit entry')
 for(const kind of ['payment','handover','flow','invoice','arInvoice','tenderClearance'])assert.deepEqual(after.records[kind],before.records[kind],kind+' stays intact')
 assert.equal(await printContent(),printBefore)
 assert.ok(!(await h.state({as:advisor.cookie})).records.checkReturn[0].reason)
 const raised=await h.api(statementPath),item=raised.invoices.find(i=>i.invoiceId===invoice.id)
 assert.equal(raised.outstandingCents,total)
 assert.equal(raised.ageing['31–60'],total)
 assert.equal(item.balance.paidCents,0)
 assert.equal(item.balance.returnedCheckCents,total)
 assert.equal(item.terms.dueOn,assignment.dueOn)
 assert.equal(raised.invoices.length,1)
 const payerView=await billing(login.cookie)
 assert.equal(payerView.balanceCents,total)
 assert.equal(payerView.invoices[0].payments[0].label,'Returned check')
 for(const privateText of [input.reason,payment.check.number,payment.check.payer,payment.check.bank])assert.ok(!JSON.stringify(payerView.invoices[0].payments).includes(privateText))
 const taxPath='/api/mallet/tax/filing?'+new URLSearchParams({from:today,to:today})
 const tax=await h.api(taxPath)
 assert.ok(tax.events.some(e=>e.paymentId===payment.id&&e.clearanceId===clearance.id))
 assert.ok(tax.excluded.some(e=>e.paymentId===payment.id&&e.reason.includes('Returned check')))
 assert.equal(tax.reviewRequired,true)
 assert.match(await (await h.request(statementPage)).text(),/Returned check.*Bank returned the check for insufficient funds/)
 assert.match(await (await h.request('/app/jobs/'+job.id)).text(),/Recorded tender net of refunds, returns and account credit/)

 const fresh=await installation()
 try{
  await restore(fresh,await archive(h))
  const restored=(await fresh.state()).records
  assert.deepEqual(restored.checkReturn,[returned])
  for(const kind of ['payment','handover','tenderClearance'])assert.deepEqual(restored[kind],before.records[kind])
  assert.deepEqual(await fresh.api(statementPath),raised)
  const replacement=await fresh.command('payment.record',{invoiceId:invoice.id,version:invoice.version,method:'cash',amountCents:total,reference:'replacement-tender',evidence:'Cash received after the check return'})
  assert.equal(replacement.amountCents,total)
  assert.equal((await fresh.api(statementPath)).outstandingCents,0)
  const replacedTax=await fresh.api(taxPath)
  assert.equal(replacedTax.events.find(e=>e.paymentId===replacement.id).taxCents,invoice.totals.salesTaxCents)
  assert.ok(replacedTax.excluded.some(e=>e.paymentId===payment.id&&e.reason.includes('Returned check')))
  const recovered=await archive(fresh),next=await installation()
  try{await restore(next,recovered);assert.equal((await next.api(statementPath)).outstandingCents,0)}finally{await next.close()}
 }finally{await fresh.close()}

 const outsider=await creditAccountFixture(h,'check-return')
 const separate=await creditInvoice(h,outsider.account,'9')
 const outsiderLogin=await portalSignIn(h,outsider.contact.email,outsider.account.name)
 const outsiderView=await billing(outsiderLogin.cookie)
 assert.deepEqual(outsiderView.invoices.map(i=>i.id),[separate.invoice.id])
 assert.equal(outsiderView.balanceCents,separate.invoice.totals.totalCents)
 assert.equal((await h.request('/api/mallet/portal/billing/'+invoice.id,{as:outsiderLogin.cookie})).status,404)
 const reservedCheck=await h.command('payment.record',{invoiceId:separate.invoice.id,version:separate.invoice.version,
  method:'check',amountCents:separate.invoice.totals.totalCents,reference:'credit-backed-check',evidence:'Original paper check'})
 await issueCredit(h,creditInput(separate.invoice,null,'credit-backed-by-check'))
 const creditBefore=(await h.state()).records
 assert.equal((await h.command('tender.returnCheck',{invoiceId:separate.invoice.id,paymentId:reservedCheck.id,
  returnedOn:today,reason:'Bank returned a check backing issued account credit'},{status:409})).error,'CHECK_RETURN_CONFLICT')
 assert.deepEqual((await h.state()).records,creditBefore)
}
