import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {archive,assetInput,installation,restore} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'
import {prepareReport} from './inspection-report-journey.mjs'

export async function inspectionQuestionsJourney(h){
 const ready=await prepareReport(h),{job,quote}=ready
 const report=await h.command('inspectionReport.review',ready.input)
 const delivered=await h.command('inspectionReport.send',{reportId:report.id,operationId:randomUUID(),to:'inspection-customer@example.test',consentEvidence:'Customer requested the private report.',consent:true})
 const path=new URL(delivered.url).pathname,staffPath='/app/jobs/'+job.id
 const advisor=await h.person('inspection-advisor@example.test','admin'),tech=await h.person('inspection-technician@example.test')
 const before=await h.state(),mailCount=h.messages.length
 const ask=(question,target=path,origin=h.origin)=>h.mf.dispatchFetch(h.origin+target+'/questions',{
  method:'POST',redirect:'manual',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({question,jobId:'ignored',reportId:'ignored',reply:'ignored'}).toString()
 })
 const customer=async(target=path,status=200)=>{const res=await h.request(target,{as:''});assert.equal(res.status,status);return res.text()}
 const staff=async()=>await (await h.request(staffPath,{as:advisor.cookie})).text()
 const price='How much will the brake pads cost?',discount='Can I get a discount on these pads?'
 assert.equal((await ask(price,path,'https://unrelated.example.test')).status,403)
 assert.equal((await ask(' ')).status,400)
 assert.equal((await ask('x'.repeat(24_001))).status,413)
 assert.equal((await ask('Please see '+delivered.url)).status,400,'Private links stay out of the transcript')
 const res=await ask(price)
 assert.equal(res.status,303);assert.equal(res.headers.get('location'),path+'#inspection-questions')
 assert.match(await customer(),/Waiting for your advisor to reply/)
 assert.doesNotMatch(await customer(),/line total \$43\.00|approved by your advisor/)
 assert.match(await staff(),/Mallet draft awaiting approval[\s\S]+Shared estimate revision 1 · Front brake pads[\s\S]+line total \$43\.00/)
 assert.equal((await h.state({as:tech.cookie})).records.inspectionReportQuestion,undefined)
 const [draft]=(await h.state()).records.inspectionReportQuestion
 const input={jobId:job.id,questionId:draft.id,version:draft.version}
 await h.command('inspectionReport.ask',{linkId:delivered.linkId,question:price},{status:404})
 await h.command('inspectionReport.approveReply',input,{as:'',status:401})
 await h.command('inspectionReport.approveReply',input,{as:tech.cookie,status:403})
 await h.command('inspectionReport.approveReply',{...input,jobId:randomUUID()},{as:advisor.cookie,status:404})
 await h.command('inspectionReport.approveReply',{...input,message:'Forged draft text'},{as:advisor.cookie})
 await h.command('inspectionReport.approveReply',input,{as:advisor.cookie,status:409})
 let html=await customer()
 assert.match(html,/Mallet draft approved by your advisor/)
 assert.ok(html.includes(`href="${path}/proposal/${report.entries[0].id}">Shared estimate revision 1 · Front brake pads`))
 assert.match(html,/line total \$43\.00/)
 assert.doesNotMatch(html,/Forged draft text|Replace and tune|costCents|inspection-advisor/)

 const measurement='What did you measure?'
 assert.equal((await ask(measurement)).status,303)
 const factual=(await h.state()).records.inspectionReportQuestion.find(q=>q.question===measurement)
 await h.command('inspectionReport.approveReply',{jobId:job.id,questionId:factual.id,version:factual.version},{as:advisor.cookie})
 assert.match(await customer(),/Shared finding · Front brake pads<\/a><\/p><p>Pad thickness: 2.5 mm/)

 assert.equal((await ask(discount)).status,303)
 assert.equal((await ask('Is it safe to keep driving?')).status,303)
 assert.equal((await ask('Can you also replace the rear pads?')).status,303)
 const wholeRepair='How much is this repair?'
 assert.equal((await ask(wholeRepair)).status,303)
 let panel=await staff()
 for(const reason of ['Discount request','Safety question','Change to repair scope'])assert.ok(panel.includes('Needs advisor · '+reason))
 const questions=(await h.state()).records.inspectionReportQuestion
 const escalated=questions.find(q=>q.question===discount)
 assert.equal(questions.find(q=>q.question===wholeRepair).draft,null,'One shared line cannot answer the price of the whole repair')
 assert.equal(escalated.draft,null)
 assert.equal(escalated.reply,null)
 assert.ok((await customer()).includes(discount))
 assert.doesNotMatch(await customer(),/Needs advisor ·|Possible discounts/)
 const message='Possible discounts can be discussed by phone. The quoted price is unchanged.'
 await h.command('inspectionReport.approveReply',{jobId:job.id,questionId:escalated.id,version:escalated.version,message},{as:advisor.cookie})
 html=await customer();assert.ok(html.includes(message))
 const overrideQuestion='What is the cost for Front brake pads?'
 assert.equal((await ask(overrideQuestion)).status,303)
 const override=(await h.state()).records.inspectionReportQuestion.find(q=>q.question===overrideQuestion)
 assert.equal(override.draft.kind,'quote')
 const custom='The shared price covers the front pads. We can confirm the complete repair price in a separate estimate.'
 const amended=await h.command('inspectionReport.approveReply',{jobId:job.id,questionId:override.id,version:override.version,useAdvisorReply:true,message:custom},{as:advisor.cookie})
 assert.equal(amended.reply.answer,null)
 assert.match(await customer(),/Reply from your advisor[\s\S]+We can confirm the complete repair price/)

 const sameReport=await h.command('diagnosisLink.create',{jobId:job.id,reportId:report.id})
 const different=await prepareReport(h,{asset:await h.command('asset.create',assetInput('ADV2-OTHER')),startAt:'2026-10-26T09:00:00Z',endAt:'2026-10-26T10:00:00Z'})
 const differentReport=await h.command('inspectionReport.review',different.input)
 const unrelated=await h.command('diagnosisLink.create',{jobId:different.job.id,reportId:differentReport.id})
 const diagnosisOnly=await h.command('diagnosisLink.create',{jobId:job.id})
 for(const link of [sameReport,unrelated,diagnosisOnly]){
  const otherPath=new URL(link.url).pathname,other=await customer(otherPath)
  assert.ok(!other.includes(price)&&!other.includes(message),'A second bearer has its own scope')
  assert.equal((await h.request(otherPath+'/questions/'+draft.id,{as:''})).status,404)
 }
 assert.equal((await ask(price,new URL(diagnosisOnly.url).pathname)).status,404)

 const after=await h.state()
 assert.deepEqual(after.records.estimate.find(q=>q.id===quote.id),before.records.estimate.find(q=>q.id===quote.id))
 assert.equal(after.records.estimate.find(q=>q.id===quote.id).authorisation??null,null)
 assert.deepEqual(after.records.approval.filter(a=>a.subjectId===quote.id),before.records.approval.filter(a=>a.subjectId===quote.id))
 assert.equal(h.messages.length,mailCount,'Asking and approving in the thread send no mail')
 const backup=await archive(h),fresh=await installation()
 try{
  await restore(fresh,backup)
  assert.deepEqual((await fresh.state()).records.inspectionReportQuestion,after.records.inspectionReportQuestion)
  assert.equal((await fresh.request(path,{as:''})).status,404)
  await shopSetup(fresh)
  const pending=after.records.inspectionReportQuestion.find(q=>q.question===wholeRepair)
  const restoredRepair=await fresh.request(staffPath)
  assert.equal(restoredRepair.status,200)
  const restoredStaff=await restoredRepair.text()
  assert.match(restoredStaff,/How much is this repair\?[\s\S]+This customer link is closed/)
  assert.doesNotMatch(restoredStaff,/Approve and publish reply/)
  await fresh.command('inspectionReport.approveReply',{jobId:job.id,questionId:pending.id,version:pending.version,message:'A reply without a local link.'},{status:404})
  const newLink=await fresh.command('diagnosisLink.create',{jobId:job.id,reportId:report.id})
  const newCustomerView=await fresh.request(new URL(newLink.url).pathname,{as:''})
  assert.equal(newCustomerView.status,200)
  assert.doesNotMatch(await newCustomerView.text(),/How much is this repair|We can confirm the complete repair price/)
  const contact=await fresh.command('contact.save',{name:'Restored inspection customer',email:'',phone:'',communication:'none',notes:''})
  const account=await fresh.command('customer.save',{name:contact.name,kind:'person',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'unknown',notes:''})
  const asset=(await fresh.state()).records.asset.find(a=>a.id===ready.asset.id)
  await fresh.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:account.id,customerVersion:account.version,reason:'Associate the inspection customer.'})
  const customerData=await fresh.command('customer.export',{customerId:account.id})
  assert.deepEqual(customerData.records.inspectionReportQuestion,after.records.inspectionReportQuestion)
  const scope={customerId:account.id,categories:['personal','import']}
  const preview=await fresh.command('retention.preview',scope)
  assert.equal(preview.counts.inspectionQuestions,after.records.inspectionReportQuestion.length)
  const receipt=await fresh.command('customer.erase',{...scope,fingerprint:preview.fingerprint,consent:true,confirm:'ERASE',reason:'Requested personal-data erasure',consentEvidence:'Owner confirmed the request.'})
  assert.equal(receipt.phase,'complete')
  assert.equal(receipt.counts.inspectionQuestions,preview.counts.inspectionQuestions)
  assert.equal((await fresh.state()).records.inspectionReportQuestion,undefined)
  assert.doesNotMatch(await (await fresh.request(new URL(newLink.url).pathname,{as:''})).text(),/Your question|Send question/)
 }finally{await fresh.close()}

 const link=after.records.diagnosisLink.find(l=>l.id===delivered.linkId)
 await h.setClock(link.expiresAt)
 assert.equal(await customer(path,404),await customer('/inspection/'+'A'.repeat(43),404))
 assert.equal((await ask(price)).status,404)
}
