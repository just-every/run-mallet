import assert from 'node:assert/strict'
import {archive,authorise,booking,installation,restore} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'

export const agreementClock='2026-11-20T12:00:00Z'

export async function serviceAgreementsJourney(h){
 await shopSetup(h)
 await h.command('tax.configure',{ratePercent:10,partsTaxable:true,laborTaxable:true})
 const advisor=await h.person('fleet-advisor@example.test','admin')
 const contact=await h.command('contact.save',{name:'Fleet manager',email:'fleet@example.test',communication:'none'})
 const fleet=name=>h.command('customer.save',{name,kind:'fleet',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,authorizerId:contact.id,taxStatus:'standard'})
 const account=await fleet('Field Services'),otherAccount=await fleet('Other Fleet')
 const link=(asset,to)=>h.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:to.id,customerVersion:to.version,reason:'Confirmed vehicle billing account'})
 const vehicle=async(label,to)=>link(await h.command('asset.create',{customerName:to.name,label,identifier:label}),to)
 const van=await vehicle('Van 1',account),secondVan=await vehicle('Van 2',account),outside=await vehicle('Other van',otherAccount)
 const plan={accountId:account.id,assetIds:[van.id,secondVan.id],firstPeriod:'2026-11',name:'Field service plan',coveredService:'Oil change',feeCents:14550,visitsPerVehicle:1}
 let owner=h.owner
 const postForm=(command,input)=>{
  const data=new URLSearchParams({command})
  for(const [key,value] of Object.entries(input))for(const item of [].concat(value))data.append(key,item)
  return h.mf.dispatchFetch(h.origin+'/app/actions',{method:'POST',redirect:'manual',headers:{cookie:owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:data.toString()})
 }
 const assertRedirect=async(response,target)=>{
  assert.equal(response.status,303,await response.text())
  assert.equal(response.headers.get('location'),target)
 }
 const submit=async(command,input,target)=>assertRedirect(await postForm(command,input),target)
 const concurrentlySubmit=async(command,input,target)=>{
  const results=await Promise.all(Array.from({length:2},()=>postForm(command,input)))
  assert.ok(results.some(response=>response.status===303))
  for(const response of results){
   if(response.status===303)await assertRedirect(response,target)
   else {assert.equal(response.status,409);assert.match(await response.text(),/Data or session authority changed/)}
  }
 }
 const receivables='/app/receivables?accountId='+account.id
 const html=async(path,options)=>{
  const response=await h.request(path,{as:owner,...options})
  assert.equal(response.status,200)
  return response.text()
 }
 const refuses=async(command,input,error,options={})=>assert.equal((await h.command(command,input,{as:owner,status:409,...options})).error,error)
 const records=async()=>(await h.state()).records
 const mailBefore=h.messages.length
 assert.match(await html('/app/receivables?accountId=unknown'),/Choose an account/)
 assert.match(await html(receivables),/Enroll vehicles/)
 await refuses('agreement.enroll',{...plan,assetIds:[van.id,outside.id]},'AGREEMENT_VEHICLE')
 await h.command('agreement.enroll',plan,{as:'',status:401})
 await h.command('agreement.enroll',plan,{as:advisor.cookie,status:403})
 await submit('agreement.enroll',{...plan,feeUsd:'145.50'},receivables+'#service-agreements')
 const [agreement]=(await records()).serviceAgreement
 assert.deepEqual(agreement.assetIds,plan.assetIds)
 assert.equal(agreement.feeCents,14550)
 await refuses('agreement.enroll',plan,'AGREEMENT_OVERLAP')
 const enrolled=await html(receivables)
 assert.match(enrolled,/Oil change/)
 assert.match(enrolled,/Van 1.*Van 2/)
 assert.doesNotMatch(enrolled,/Other van/)
 assert.match(enrolled,/Prepare billing draft/)

 const november={agreementId:agreement.id,period:'2026-11'}
 const december={agreementId:agreement.id,period:'2026-12'}
 await refuses('agreement.prepareDraft',december,'AGREEMENT_PERIOD')
 await concurrentlySubmit('agreement.prepareDraft',november,receivables+'#service-agreements')
 const draft=await h.command('agreement.prepareDraft',november)
 assert.equal(draft.status,'draft')
 assert.equal(draft.feeCents,14550)
 assert.deepEqual((await records()).serviceAgreementDraft,[draft])
 assert.match(await html(receivables),/2026-11 \(UTC\) · \$145\.50 USD · Draft/)

 const book=async(asset,day)=>(await booking(h,{asset:(await records()).asset.find(a=>a.id===asset.id),startAt:`2026-11-${day}T09:00:00Z`,endAt:`2026-11-${day}T10:00:00Z`})).job
 const job=await book(van,'16'),repeat=await book(van,'17'),otherJob=await book(outside,'18'),secondJob=await book(secondVan,'19')
 const repair='/app/jobs/'+job.id
 const redemption={...november,jobId:job.id,version:job.version}
 assert.match(await html(repair),/Redeem covered visit/)
 assert.doesNotMatch(await html('/app/jobs/'+otherJob.id),/Redeem covered visit/)
 assert.doesNotMatch(await html(repair,{as:advisor.cookie}),/Field service plan/)
 await refuses('agreement.redeemVisit',{...november,jobId:otherJob.id,version:otherJob.version},'AGREEMENT_VEHICLE')
 await h.command('agreement.redeemVisit',redemption,{as:advisor.cookie,status:403})

 // Concurrent requests can meet the command store's version fence. Retrying
 // either one must resolve to the same durable redemption.
 await concurrentlySubmit('agreement.redeemVisit',redemption,repair)
 const visit=await h.command('agreement.redeemVisit',redemption)
 assert.deepEqual((await records()).serviceAgreementRedemption,[visit])
 assert.match(await html(repair),/Covered visit redeemed for 2026-11/)
 assert.equal((await records()).event.filter(event=>event.kind==='agreement.redeemVisit').length,1)
 const advisorRecords=(await h.state({as:advisor.cookie})).records
 assert.equal(advisorRecords.serviceAgreementRedemption,undefined)
 assert.ok(!advisorRecords.event.some(event=>event.kind.startsWith('agreement.')))
 await refuses('agreement.redeemVisit',{...november,jobId:repeat.id,version:repeat.version},'AGREEMENT_VISITS')
 assert.match(await html('/app/jobs/'+secondJob.id),/1 available for this vehicle/)

 const covered={kind:'labor',description:'Oil change',unitCents:0,quantity:1}
 const extra={kind:'part',description:'Cabin filter',unitCents:8000,quantity:1}
 const jobVersion=async()=>(await records()).job.find(row=>row.id===job.id).version
 const initial=await h.command('estimate.prepare',{jobId:job.id,version:await jobVersion(),lines:[covered,extra]})
 const [coveredLine,extraLine]=initial.revisions[0].lines
 const work=async(estimate,line,options)=>h.command('work.record',{jobId:job.id,version:await jobVersion(),estimateId:estimate.id,revision:1,lineId:line.id,quantity:1},options)
 assert.equal((await work(initial,coveredLine,{status:409})).error,'NOT_AUTHORISED')
 const approved=await authorise(h,initial,[coveredLine.id])
 assert.equal(approved.authorisation.totals.totalCents,0)
 await work(approved,coveredLine)
 assert.equal((await work(approved,extraLine,{status:409})).error,'NOT_AUTHORISED')
 const supplement=await h.command('estimate.prepare',{jobId:job.id,version:await jobVersion(),supplement:true,reason:'Separate customer decision for the cabin filter',lines:[extra]})
 await work(await authorise(h,supplement),supplement.revisions[0].lines[0])

 await h.setClock('2026-12-01T12:00:00Z')
 owner=await h.signInAs('owner@example.test')
 assert.match(await html(receivables),/Next billing month 2026-12/)
 await submit('agreement.prepareDraft',december,receivables+'#service-agreements')
 const secondDraft=await h.command('agreement.prepareDraft',december,{as:owner})
 assert.equal(secondDraft.period,'2026-12')
 assert.notEqual(secondDraft.id,draft.id)
 assert.equal(secondDraft.feeCents,draft.feeCents)

 await submit('agreement.cancel',{agreementId:agreement.id},receivables+'#service-agreements')
 await refuses('agreement.redeemVisit',{...november,jobId:secondJob.id,version:secondJob.version},'AGREEMENT_CANCELED')
 assert.deepEqual(await h.command('agreement.prepareDraft',november,{as:owner}),draft,'Replay after cancellation returns the old draft')
 const canceled=await html(receivables)
 assert.match(canceled,/Canceled/)
 assert.match(canceled,/Billing drafts for review/)
 assert.doesNotMatch(canceled,/Prepare billing draft/)
 assert.equal(h.messages.length,mailBefore)
 const statement=await h.api('/api/mallet/receivables?accountId='+account.id,undefined,{as:owner})
 assert.equal(statement.outstandingCents,0,'A billing draft creates no receivable')

 // Advance to when the following draft would have become due.
 await h.setClock('2027-01-01T12:00:00Z')
 owner=await h.signInAs('owner@example.test')
 await refuses('agreement.prepareDraft',{agreementId:agreement.id,period:'2027-01'},'AGREEMENT_CANCELED')
 await h.command('customer.linkAsset',{assetId:van.id,version:(await h.state({as:owner})).records.asset.find(a=>a.id===van.id).version,customerId:otherAccount.id,customerVersion:otherAccount.version,reason:'Confirmed fleet transfer'},{as:owner})
 const former=await h.command('customer.export',{customerId:account.id},{as:owner})
 const receiving=await h.command('customer.export',{customerId:otherAccount.id},{as:owner})
 assert.deepEqual(former.records.serviceAgreementRedemption,[visit])
 assert.ok(former.records.event.some(event=>event.kind==='agreement.redeemVisit'&&event.subjectId===visit.id))
 assert.equal(receiving.records.serviceAgreementRedemption,undefined)
 assert.ok(!receiving.records.event?.some(event=>event.kind.startsWith('agreement.')))
 const current=await h.state({as:owner})
 assert.deepEqual(current.records.serviceAgreementDraft.sort((a,b)=>a.period.localeCompare(b.period)),[draft,secondDraft])
 assert.deepEqual(current.records.serviceAgreementRedemption,[visit])
 assert.equal(current.records.invoice?.length??0,0)
 assert.equal(current.records.payment?.length??0,0)

 const fresh=await installation({clock:agreementClock,bindings:{OWNER_EMAIL:'fleet-recovery@example.test'}})
 try{
  // The original sign-in is valid at the original clock for an owner export.
  await h.setClock(agreementClock)
  await restore(fresh,await archive(h))
  const recovered=(await fresh.state()).records
  assert.deepEqual(recovered.serviceAgreement,current.records.serviceAgreement)
  assert.deepEqual(recovered.serviceAgreementRedemption,[visit])
  assert.deepEqual(recovered.serviceAgreementDraft.sort((a,b)=>a.period.localeCompare(b.period)),[draft,secondDraft])
  await fresh.state({as:h.owner,status:401})
  await shopSetup(fresh)
  const merge={sourceId:account.id,sourceVersion:account.version,targetId:otherAccount.id,targetVersion:otherAccount.version}
  const preview=await fresh.command('customer.mergePreview',merge)
  await fresh.command('customer.merge',{...merge,previewHash:preview.previewHash,identityEvidence:'Reviewed company merger',reason:'Consolidate duplicate accounts',consentEvidence:'Both account representatives confirmed'})
  const merged=await fresh.request('/app/receivables?accountId='+otherAccount.id)
  assert.equal(merged.status,200)
  const mergedPage=await merged.text()
  assert.match(mergedPage,/Originally enrolled under Field Services/)
  assert.match(mergedPage,/2026-12 \(UTC\) · \$145\.50 USD · Draft/)
  assert.doesNotMatch(mergedPage,/Prepare billing draft/)
 }finally{await fresh.close()}

 // Simulate an archive whose individually valid draft skips the first month.
 const broken=await installation({clock:agreementClock,bindings:{OWNER_EMAIL:'fleet-invalid-recovery@example.test'}})
 try{
  const db=await h.mf.getD1Database('DB')
  await db.prepare("DELETE FROM mallet_records WHERE kind='serviceAgreementDraft' AND id=?").bind(draft.id).run()
  const refusal=await restore(broken,await archive(h),{status:409})
  assert.equal(refusal.error,'mallet_graph:service_agreement_draft_sequence')
  assert.equal((await broken.state()).records.serviceAgreement,undefined)
 }finally{await broken.close()}
}
