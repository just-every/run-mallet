import assert from 'node:assert/strict'
import {archive,installation,restore} from '../harness.mjs'
import {decide} from './approval-journey.mjs'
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
 const signer='Zoë 佐藤'
 let signed
 const other=await readyInvoice(h,{asset:otherAsset,authorize:async(h,estimate)=>{
  const quote=await h.command('estimate.approve',{estimateId:estimate.id,version:estimate.version,revision:1})
  const [pads,labor]=quote.revisions[0].lines
  const link=await h.command('approvalLink.create',{estimateId:quote.id,version:quote.version,revision:1})
  const result=await decide(h,new URL(link.url).pathname,{['line-'+pads.id]:'approve',['line-'+labor.id]:'decline',typedName:signer,consent:'yes'})
  assert.equal(result.status,200)
  const {records}=await h.state()
  signed=records.approvalLink.find(r=>r.id===link.id).decision
  return records.estimate.find(r=>r.id===quote.id)
 }})
 const wrongHandover=await collect(h,other)
 const pagePath=invoice=>'/app/invoices/'+invoice.id+'/payment'
 const path=pagePath(first.invoice),as=manager.cookie
 const post=(values,headers={},url=path,cookie=as)=>h.mf.dispatchFetch(h.origin+url,{
  method:'POST',redirect:'manual',headers:{origin:h.origin,cookie,'content-type':'application/x-www-form-urlencoded',...headers},
  body:new URLSearchParams(values).toString(),
 })
 const page=async()=>{
  const response=await h.request(path,{as})
  assert.equal(response.status,200)
  return response.text()
 }
 const workspace=await h.request('/app/staff',{as})
 assert.ok((await workspace.text()).includes(path),'The manager can open payment evidence from the staff workspace')
 const invoicePage=await h.request('/app/invoices/'+first.invoice.id)
 assert.ok((await invoicePage.text()).includes(`href="${path}#chargeback-evidence">Chargeback evidence`),'The owner can open evidence from the invoice')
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
 assert.match(html,/2020-12-08 09:00 UTC/)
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

 const evidenceHash=(/name="evidenceHash" value="([a-f0-9]{64})"/.exec(html))?.[1]
 assert.ok(evidenceHash,'The approval form binds the displayed evidence')
 assert.equal((await post({...approve,handoverId,evidenceHash:'0'.repeat(64)})).status,409)
 assert.equal((await h.request(download,{as})).status,409)
 const approval={...approve,handoverId,evidenceHash}
 const db=await h.mf.getD1Database('DB')
 await db.prepare('UPDATE mallet_session_proofs SET step_up_until=0 WHERE operator_id=?').bind(manager.id).run()
 const needsProof=await post(approval)
 assert.equal(needsProof.status,403)
 const security=('/app/security?stepUp=1&returnTo='+encodeURIComponent(path+'#chargeback-evidence'))
 assert.ok((await needsProof.text()).includes(security.replace('&','&amp;')))
 assert.match(await (await h.request(security,{as})).text(),/Confirm with authenticator app/)
 assert.equal((await h.request(download,{as})).status,409)
 await h.stepUp(as)
 assert.equal((await post(approval)).status,303)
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
  'Brake pads · 2 × $25.00','Authorized amounts: Subtotal $230.00',
  `Handover receipt ${handoverId}`,'Collected by Cedar Bikes','Vehicle key: 1 of 1 returned',
 ])assert.ok(content.includes(evidence),evidence)
 assert.doesNotMatch(content,/Other Repair Customer|OTHER-REPAIR-002/)
 assert.equal((await h.request(pagePath(other.invoice)+'/disputes/'+dispute.id+'/download',{as})).status,404)
 assert.equal((await h.request(download,{as:''})).status,303)
 assert.equal((await h.request(download,{as:advisor.cookie})).status,403)
 assert.equal((await h.request(download+'?format=text',{as:advisor.cookie})).status,403)
 const plain=await h.request(download+'?format=text',{as})
 assert.equal(plain.headers.get('content-type'),'text/plain; charset=utf-8')
 const plainText=await plain.text()
 assert.match(plainText,/Signed paper estimate in workshop custody, reference CB-20/)
 await db.prepare("UPDATE mallet_records SET value=json_set(value,'$.location','other-shop') WHERE kind='invoice' AND id=?").bind(first.invoice.id).run()
 assert.equal((await h.request(download,{as})).status,404)
 assert.equal((await h.request(download+'?format=text',{as})).status,404)
 await db.prepare("UPDATE mallet_records SET value=json_remove(value,'$.location') WHERE kind='invoice' AND id=?").bind(first.invoice.id).run()

 await h.command('invoice.export',{invoiceId:first.invoice.id,version:first.invoice.version})
 assert.equal((await post(approval)).status,303)
 const repeated=await h.request(download,{as})
 assert.deepEqual(Buffer.from(await repeated.arrayBuffer()),bytes,'A retry and a later invoice export preserve the approved bytes')
 const saved=(await h.state()).records.stripeDispute.find(r=>r.id===dispute.id)
 assert.equal(saved.version,dispute.version+1,'Approval has one durable revision')
 assert.equal(saved.approval.by.id,manager.id)

 const otherPath=pagePath(other.invoice)
 await db.prepare("UPDATE mallet_records SET value=json_set(value,'$.location','other-shop') WHERE kind='job' AND id=?").bind(other.job.id).run()
 assert.equal((await h.request(otherPath,{as})).status,404)
 assert.equal((await post({...record,caseReference:'SYNTHETIC-SIGNED',deadline:'2099-12-08T09:00'},{},otherPath)).status,404)
 await db.prepare("UPDATE mallet_records SET value=json_remove(value,'$.location') WHERE kind='job' AND id=?").bind(other.job.id).run()
 assert.equal((await post({...record,caseReference:'SYNTHETIC-SIGNED',deadline:'2099-12-08T09:00'},{},otherPath,h.owner)).status,303)
 const signedCase=(await h.state()).records.stripeDispute.find(r=>r.caseReference==='SYNTHETIC-SIGNED')
 const signedPage=await (await h.request(otherPath)).text()
 assert.ok(signedPage.includes(signed.receiptSha256),'The native preview includes the complete signed decision receipt')
 const signedHash=(/name="evidenceHash" value="([a-f0-9]{64})"/.exec(signedPage))?.[1]
 assert.ok(signedHash)
 assert.equal((await post({command:'stripe.disputeApprove',disputeId:signedCase.id,version:signedCase.version,handoverId:wrongHandover,evidenceHash:signedHash},{},otherPath,h.owner)).status,303)
 const signedDownload=otherPath+'/disputes/'+signedCase.id+'/download'
 const signedText=await (await h.request(signedDownload+'?format=text')).text()
 for(const value of [signer,signed.receiptSha256,signed.receipt.consent,signed.receipt.signature,'Declined line '+signed.receipt.declined[0].lineId]){
  assert.ok(signedText.includes(value),'Signed decision retains '+value)
 }
 const originals=(await h.state()).records.stripeDispute
 const recovered=await installation()
 try{
  await restore(recovered,await archive(h))
  await shopSetup(recovered)
  const copy=await recovered.request(download)
  assert.equal(copy.status,200)
  assert.deepEqual(Buffer.from(await copy.arrayBuffer()),bytes,'A fresh installation retains the approved PDF')
  assert.equal(await (await recovered.request(download+'?format=text')).text(),plainText)
  assert.equal(await (await recovered.request(signedDownload+'?format=text')).text(),signedText)
  assert.deepEqual((await recovered.state()).records.stripeDispute,originals,'Restore keeps every field of approved and pending cases')
  assert.equal((await recovered.request(download,{as})).status,303,'The source manager grant does not cross installations')
 }finally{await recovered.close()}
 await h.command('staff.revoke',{operatorId:manager.id,version:1,role:'manager',location:'shop',reason:'Manager changed roles',confirm:'grant-staff'})
 assert.equal((await h.request(download,{as})).status,403,'Revoking the grant removes packet access')
}
