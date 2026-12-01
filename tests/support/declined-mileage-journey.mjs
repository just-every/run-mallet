import assert from 'node:assert/strict'
import {chromium} from '@playwright/test'
import {archive,assetInput,installation,restore} from '../harness.mjs'
import {declinedFixture,declinedScheduleFields,OUTREACH_CLOCK} from './outreach-journey.mjs'

const formPost=(h,path,fields,{as='',origin=h.origin}={})=>h.mf.dispatchFetch(h.origin+path,{
 method:'POST',redirect:'manual',headers:{origin,'content-type':'application/x-www-form-urlencoded',...(as?{cookie:as}:{})},
 body:new URLSearchParams(fields)
})

export async function declinedMileageJourney(){
 const h=await installation({clock:OUTREACH_CLOCK,network:true,secureNetwork:true})
 try{
  const f=await declinedFixture(h),{item,quote,job}=f
  const source={jobId:job.id,declinedWorkId:item.id,itemVersion:item.version}
  const reviewPath='/app/jobs/'+job.id+'/declined-review'
  const advisor=await h.person('mileage-advisor@example.test','admin'),member=await h.person('mileage-tech@example.test')
  const asAdvisor={as:advisor.cookie}
  const page=async()=>await (await h.request(reviewPath,asAdvisor)).text()
  const original=(await h.state()).records.estimate.find(q=>q.id===item.estimateId)
  const sibling=await h.command('decline.record',{estimateId:original.id,version:original.version,lineId:original.revisions[0].lines[1].id,readingId:item.reading.id,reason:'Deferred separately',evidence:'Same signed decision',dueValue:item.dueValue})
  const queue=await h.command('outreach.schedule',await declinedScheduleFields(h,f))
  const before=h.messages.length
  const initial=await page()
  assert.match(initial,/Shop-set due mileage: 1,200 miles · Current quote: \$64\.50 including tax/)
  assert.match(initial,/Create private mileage link/)
  await h.command('declineReview.createMileageLink',source,{as:'',status:401})
  await h.command('declineReview.createMileageLink',source,{as:member.cookie,status:403})
  await h.command('declineReview.customerMileage',source,{status:404})

  const linkScreen=await formPost(h,'/app/actions',{command:'declineReview.createMileageLink',...source},asAdvisor)
  assert.equal(linkScreen.status,200)
  assert.equal(linkScreen.headers.get('referrer-policy'),'no-referrer')
  const path=(await linkScreen.text()).match(/\/declined-mileage\/[\w-]{43}/)?.[0]
  assert.ok(path,'The advisor can copy the private link')
  const customer=await h.request(path,{as:''})
  assert.equal(customer.status,200)
  assert.equal(customer.headers.get('cache-control'),'private, no-store')
  const customerForm=await customer.text()
  assert.match(customerForm,/Odometer reading \(miles\)/)
  assert.match(customerForm,/Brake pads/)
  assert.doesNotMatch(customerForm,/Recorded signed decision/)
  assert.equal((await formPost(h,path,{value:1300},{origin:'https://elsewhere.test'})).status,403)
  for(const value of ['',-1,1.2,100_000_001])assert.equal((await formPost(h,path,{value})).status,400)

  const browser=await chromium.launch({headless:true,...(process.env.MALLET_CHROMIUM?{executablePath:process.env.MALLET_CHROMIUM}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
  try{
   const customerPage=await browser.newPage({ignoreHTTPSErrors:true})
   await customerPage.goto(h.origin+path)
   await customerPage.getByLabel('Odometer reading (miles)',{exact:true}).fill('1300')
   const [receipt]=await Promise.all([
    customerPage.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname===path),
    customerPage.getByRole('button',{name:'Send reading',exact:true}).click()
   ])
   assert.equal(receipt.status(),200,'A signed-out browser can submit the same-origin form')
   assert.ok(!(receipt.request().headers().referer??'').includes(path),'The browser sends no private path in Referer')
   assert.match(await customerPage.locator('main').innerText(),/Reading received/)
  }finally{await browser.close()}
  assert.equal((await formPost(h,path,{value:5000,declinedWorkId:sibling.id})).status,200,'A retry returns the receipt without changing the service or reading')
  const pending=await page()
  assert.match(pending,/1,300 miles<\/strong>/)
  assert.match(pending,/Awaiting advisor review/)
  assert.match(pending,/Mileage threshold not reached/)
  let state=await h.state(),reply=state.records.declinedMileageReply[0]
  assert.equal(state.records.declinedMileageReply.length,1)
  assert.equal(reply.declinedWorkId,item.id)
  assert.equal(reply.value,1300)
  assert.equal(reply.review,null)
  assert.equal(JSON.stringify(state.records).includes(path),false,'Business records keep no bearer link')
  await h.cron('2026-11-01T14:00:00Z')
  assert.equal(h.messages.length,before)
  assert.equal((await h.state()).records.outreach.find(r=>r.id===queue.id).status,'pending')

  const review={...source,replyId:reply.id,version:reply.version,decision:'accept'}
  await h.command('declineReview.reviewMileage',review,{as:member.cookie,status:403})
  await h.command('declineReview.reviewMileage',{...review,declinedWorkId:sibling.id,itemVersion:sibling.version},{...asAdvisor,status:409})
  const approved=await formPost(h,'/app/actions',{command:'declineReview.reviewMileage',...review},asAdvisor)
  assert.equal(approved.status,303)
  assert.equal(approved.headers.get('location'),reviewPath)
  reply=await h.command('declineReview.reviewMileage',review,asAdvisor)
  assert.equal(reply.review.by.id,advisor.id)
  assert.equal(reply.version,2,'Replaying the review keeps the same revision')
  assert.match(await page(),/Accepted for follow-up/)
  assert.match(await page(),/Mileage threshold reached/)
  const captured=await h.command('declineReview.refresh',{...source,version:0},asAdvisor)
  assert.equal(captured.revisions[0].reading.id,reply.id)
  assert.equal(captured.revisions[0].threshold.distance,true)
  assert.ok(captured.revisions[0].citations.some(c=>c.kind==='declinedMileageReply'&&c.id===reply.id))
  const siblingReview=await h.command('declineReview.refresh',{...source,declinedWorkId:sibling.id,itemVersion:sibling.version,version:0},asAdvisor)
  assert.equal(siblingReview.revisions[0].threshold.distance,false,'A different service does not use this reply')

  await h.cron('2026-11-01T14:15:00Z')
  await h.cron('2026-11-01T14:30:00Z')
  assert.equal(h.messages.length,before+1)
  state=await h.state()
  assert.equal(state.records.outreach.find(r=>r.id===queue.id).status,'accepted')
  assert.equal(state.records.event.filter(r=>r.kind==='declineReview.reviewMileage').length,1)
  assert.deepEqual(state.records.declinedWork.find(r=>r.id===item.id),item)
  assert.deepEqual(state.records.estimate.find(q=>q.id===original.id),original)
  assert.deepEqual(state.records.estimate.find(q=>q.id===quote.id),quote)
  assert.equal(state.records.reading.length,1,'The original shop reading remains the only vehicle-wide reading')

  const backup=await archive(h)
  assert.ok(backup[0].excludedTables.includes('mallet_declined_mileage_links'))
  const fresh=await installation({clock:OUTREACH_CLOCK})
  try{
   await restore(fresh,backup)
   assert.deepEqual((await fresh.state()).records.declinedMileageReply,[reply])
   assert.equal((await fresh.request(path,{as:''})).status,404)
  }finally{await fresh.close()}

  const replacementPath=new URL((await h.command('declineReview.createMileageLink',source,asAdvisor)).url).pathname
  assert.equal((await h.request(path,{as:''})).status,404)
  assert.equal((await formPost(h,replacementPath,{value:900})).status,200)
  const low=(await h.state()).records.declinedMileageReply.find(r=>r.value===900)
  const lowReview={...source,replyId:low.id,version:low.version}
  assert.equal((await h.command('declineReview.reviewMileage',{...lowReview,decision:'accept'},{...asAdvisor,status:409})).error,'MILEAGE_REGRESSION')
  const dismissed=await h.command('declineReview.reviewMileage',{...lowReview,decision:'dismiss'},asAdvisor)
  assert.match(await page(),/Dismissed/)
  const transferPath=new URL((await h.command('declineReview.createMileageLink',source,asAdvisor)).url).pathname
  assert.equal((await h.request(transferPath,{as:''})).status,200)
  const contact=await h.command('contact.save',{name:'New customer',communication:'none'})
  const account=await h.command('customer.save',{name:f.asset.customerName,kind:'person',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'unknown'})
  const asset=(await h.state()).records.asset.find(a=>a.id===item.assetId)
  await h.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:account.id,customerVersion:account.version,reason:'Vehicle sold to the new customer'})
  assert.equal((await h.request(transferPath,{as:''})).status,404)
  assert.equal((await formPost(h,transferPath,{value:1400})).status,404)
  await h.command('declineReview.createMileageLink',source,{...asAdvisor,status:409})
  state=await h.state()
  assert.deepEqual(state.records.declinedMileageReply.sort((a,b)=>b.value-a.value),[reply,dismissed])
  assert.deepEqual(state.records.declinedWork.find(r=>r.id===item.id),item)
  assert.doesNotMatch(await page(),/Customer mileage reply/,'The live mileage panel is unavailable after transfer')
 }finally{await h.close()}
}

export async function declinedMileageCustodyJourney(){
 const h=await installation({clock:OUTREACH_CLOCK})
 try{
  const createAccount=async name=>{
   const contact=await h.command('contact.save',{name,communication:'none'})
   return h.command('customer.save',{name,kind:'person',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'unknown'})
  }
  const linkAsset=(asset,account,reason)=>h.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:account.id,customerVersion:account.version,reason})
  const name='Cedar Bikes',original=await createAccount(name),successor=await createAccount(name)
  const vehicle=await linkAsset(await h.command('asset.create',assetInput()),original,'Registered owner')
  const {item,job}=await declinedFixture(h,vehicle)
  const source={jobId:job.id,declinedWorkId:item.id,itemVersion:item.version}
  const path=new URL((await h.command('declineReview.createMileageLink',source)).url).pathname
  assert.equal((await formPost(h,path,{value:1350})).status,200)
  const pending=(await h.state()).records.declinedMileageReply[0]
  const reply=await h.command('declineReview.reviewMileage',{...source,replyId:pending.id,version:pending.version,decision:'accept'})
  const packet=await h.command('declineReview.refresh',{...source,version:0})
  assert.equal(packet.revisions[0].reading.id,reply.id)
  const hold=await h.command('retention.hold',{customerId:original.id,jobId:item.jobId,scope:'personal',reason:'Preserve the private reply for a customer record review',caseReference:'Mileage custody'})
  const currentVehicle=(await h.state()).records.asset.find(a=>a.id===vehicle.id)
  await linkAsset(currentVehicle,successor,'Vehicle sold to a different account with the same name')
  const oldCustomer=await h.command('customer.export',{customerId:original.id})
  assert.deepEqual(oldCustomer.records.declinedMileageReply,[reply])
  const newCustomer=await h.command('customer.export',{customerId:successor.id})
  assert.equal(newCustomer.records.declinedMileageReply,undefined,'A vehicle transfer does not transfer the previous customer’s private reply')
  const newCustomerPacket=newCustomer.records.declinedReview.find(r=>r.id===packet.id)
  assert.equal(newCustomerPacket.revisions[0].reading,null)
  assert.equal(newCustomerPacket.revisions[0].threshold.distance,null)
  assert.ok(!newCustomerPacket.revisions[0].citations.some(c=>c.id===reply.id))
  assert.deepEqual((await h.state()).records.declinedReview,[packet],'Customer export preserves the stored packet')

  const categories=['personal','import'],eraseInput={customerId:original.id,categories}
  const preview=()=>h.command('retention.preview',eraseInput)
  const protectedPlan=await preview()
  assert.equal(protectedPlan.counts.mileageReplies,0)
  assert.ok(protectedPlan.held.some(row=>row.id===hold.id))
  await h.command('retention.release',{holdId:hold.id,version:hold.version,consent:true,reason:'Review complete'})
  const planned=await preview()
  assert.equal(planned.counts.mileageReplies,1)
  const erased=await h.command('customer.erase',{...eraseInput,fingerprint:planned.fingerprint,consent:true,confirm:'ERASE',reason:'Remove eligible private data',consentEvidence:'Reviewed customer request'})
  assert.equal(erased.counts.mileageReplies,1)
  const after=(await h.state()).records
  assert.deepEqual(after.declinedMileageReply,[{...reply,version:reply.version+1,review:null,value:null,erasedAt:erased.at}])
  assert.deepEqual(after.declinedWork.find(r=>r.id===item.id),item)
  assert.equal(after.declinedReview[0].revisions[0].reading,null)
  assert.equal(after.asset.find(a=>a.id===vehicle.id).customerAccountId,successor.id)
  const backup=await archive(h),fresh=await installation({clock:OUTREACH_CLOCK})
  try{
   await restore(fresh,backup)
   const restored=(await fresh.state()).records
   assert.deepEqual(restored.declinedMileageReply,after.declinedMileageReply)
   assert.deepEqual(restored.declinedReview,after.declinedReview)
   assert.equal((await fresh.request(path,{as:''})).status,404)
  }finally{await fresh.close()}
 }finally{await h.close()}
}
