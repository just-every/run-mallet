import assert from 'node:assert/strict'
import {archive,installation,restore} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'
import {handoverInput} from './handover-input.mjs'
import {readyInvoice} from './return-journey.mjs'

async function collect(h,{job,invoice}) {
 const {overrideId,...input}=await handoverInput(h,job.id,job.asset.customerName)
 await h.command('payment.record',{
  jobId:job.id,invoiceId:invoice.id,version:invoice.version,invoiceRevision:invoice.revision,
  method:'other',amountCents:invoice.totals.totalCents,reference:'terminal-'+invoice.number,
  evidence:'Staff recorded an external terminal payment for this repair',
 })
 return (await h.command('flow.collect',input)).collection.handoverId
}

// invoicePdf retains every display line as Unicode ActualText, including wrapped lines.
function pdfText(bytes) {
 return [...bytes.toString('ascii').matchAll(/\/ActualText <FEFF([0-9A-F]+)>/g)].map(([,hex])=>{
  const encoded=Buffer.from(hex,'hex')
  return encoded.swap16().toString('utf16le')
 }).join('')
}

export async function disputeJourney(h) {
 await shopSetup(h)
 const manager=await h.person('chargeback-manager@example.test'),advisor=await h.person('chargeback-advisor@example.test','admin')
 await h.command('staff.grant',{operatorId:manager.id,version:0,role:'manager',location:'shop',refundCents:10000,reason:'Manager handles processor cases',confirm:'grant-staff'})
 await h.stepUp(manager.cookie)
 const first=await readyInvoice(h)
 const otherAsset=await h.command('asset.create',{customerName:'Other Repair Customer',customerEmail:'other@example.test',label:'Other repair asset',identifier:'OTHER-REPAIR-002'})
 const other=await readyInvoice(h,{asset:otherAsset})
 const wrongHandover=await collect(h,other)
 const pagePath=invoice=>'/app/invoices/'+invoice.id+'/payment'
 const path=pagePath(first.invoice),as=manager.cookie
 const post=(values,options={})=>h.mf.dispatchFetch(h.origin+path,{
  method:'POST',redirect:'manual',headers:{origin:h.origin,cookie:as,'content-type':'application/x-www-form-urlencoded',...options},
  body:new URLSearchParams(values).toString(),
 })
 const page=async()=>{
  const response=await h.request(path,{as})
  assert.equal(response.status,200)
  return response.text()
 }
 const workspace=await h.request('/app/staff',{as})
 assert.ok((await workspace.text()).includes(path),'The manager can open payment evidence from the staff workspace')
 assert.equal((await h.request(path,{as:advisor.cookie})).status,403)
 assert.equal((await h.request('/app/stripe',{as})).status,403,'Evidence access does not permit collecting Stripe payments')
 assert.match(await page(),/Chargeback evidence packets/)

 const record={command:'stripe.disputeRecord',caseReference:'SYNTHETIC-CASE-001'}
 assert.equal((await post({...record,deadline:'2026-02-30T09:00'})).status,400)
 assert.equal((await post({...record,deadline:'2020-12-08T09:00'},{origin:'https://other.example.test'})).status,403)
 const created=await post({...record,deadline:'2020-12-08T09:00'})
 assert.equal(created.status,303)
 assert.equal(created.headers.get('location'),path+'#chargeback-evidence')
 assert.equal((await post({...record,caseReference:'SYNTHETIC-FUTURE',deadline:'2099-12-08T09:00'})).status,303)
 let html=await page()
 assert.match(html,/SYNTHETIC-CASE-001<\/strong><p>[^]*?datetime="2020-12-08T09:00:00.000Z"[^]*?Response deadline overdue/)
 assert.match(html,/SYNTHETIC-FUTURE<\/strong><p>[^]*?Response deadline upcoming/)
 assert.match(html,/Waiting for the documented handover/)
 assert.doesNotMatch(html,/Approve evidence packet|Download approved packet/)
 const dispute=(await h.state()).records.stripeDispute.find(r=>r.caseReference===record.caseReference)
 const download=path+'/disputes/'+dispute.id+'/download'
 const approve={command:'stripe.disputeApprove',disputeId:dispute.id,version:dispute.version}
 assert.equal((await h.request(download,{as})).status,409)
 assert.equal((await post({...approve,handoverId:wrongHandover})).status,409,'Another repair cannot supply a missing handover')
 const handoverId=await collect(h,first)
 html=await page()
 assert.match(html,/Review invoice, authorization, quality and handover evidence/)
 assert.ok(html.includes(handoverId))
 assert.doesNotMatch(html,/Other Repair Customer|OTHER-REPAIR-002/)
 const refused=await post({...approve,handoverId:wrongHandover})
 assert.equal(refused.status,409)
 assert.match(await refused.text(),/exact repair and invoice/)
 assert.equal((await h.request(download,{as})).status,409)

 assert.equal((await post({...approve,handoverId})).status,303)
 assert.match(await page(),/Download approved packet \(PDF\)/)
 const approved=await h.request(download,{as})
 assert.equal(approved.status,200)
 assert.equal(approved.headers.get('content-type'),'application/pdf')
 assert.equal(approved.headers.get('cache-control'),'no-store')
 assert.match(approved.headers.get('content-disposition'),/^attachment;.*\.pdf"$/)
 const bytes=Buffer.from(await approved.arrayBuffer()),content=pdfText(bytes)
 assert.equal(bytes.subarray(0,8).toString(),'%PDF-1.4')
 for(const evidence of [
  'SYNTHETIC-CASE-001','2020-12-08T09:00:00.000Z','Packet approved by chargeback-manager',
  `Invoice ${first.invoice.number} · revision ${first.invoice.revision}`,'Brake pads · 1 × $25.00','total $26.88 USD',
  'Signed paper estimate in workshop custody, reference CB-20','Independent reviewer · safe to release',
  `Handover receipt ${handoverId}`,'Collected by Cedar Bikes','Vehicle key: 1 of 1 returned',
 ])assert.ok(content.includes(evidence),evidence)
 assert.doesNotMatch(content,/Other Repair Customer|OTHER-REPAIR-002/)
 assert.equal((await h.request(pagePath(other.invoice)+'/disputes/'+dispute.id+'/download',{as})).status,404)
 assert.equal((await h.request(download,{as:''})).status,303)
 assert.equal((await h.request(download,{as:advisor.cookie})).status,403)

 await h.command('invoice.export',{invoiceId:first.invoice.id,version:first.invoice.version})
 assert.equal((await post({...approve,handoverId})).status,303)
 const repeated=await h.request(download,{as})
 assert.deepEqual(Buffer.from(await repeated.arrayBuffer()),bytes,'A retry and a later invoice export preserve the approved bytes')
 const saved=(await h.state()).records.stripeDispute.find(r=>r.id===dispute.id)
 assert.equal(saved.version,dispute.version+1,'Approval has one durable revision')
 assert.equal(saved.approval.by.id,manager.id)
 const recovered=await installation()
 try{
  await restore(recovered,await archive(h))
  await shopSetup(recovered)
  const copy=await recovered.request(download)
  assert.equal(copy.status,200)
  assert.deepEqual(Buffer.from(await copy.arrayBuffer()),bytes,'A fresh installation retains the approved PDF')
 }finally{await recovered.close()}
 await h.command('staff.revoke',{operatorId:manager.id,version:1,role:'manager',location:'shop',reason:'Manager changed roles',confirm:'grant-staff'})
 assert.equal((await h.request(download,{as})).status,403,'Revoking the grant removes packet access')
}
