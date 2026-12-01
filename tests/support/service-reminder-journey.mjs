import assert from 'node:assert/strict'
import {archive,authorise,booking,estimate,installation,restore} from '../harness.mjs'
import {bookingPost,bookingService} from './booking-journey.mjs'
import {shopSetup} from './diagnosis-journey.mjs'
import {qualityReady} from './quality-ready.mjs'

const beforeMidnight='2026-10-20T23:45:00Z',afterMidnight='2026-10-21T00:05:00Z',allowedTime='2026-10-21T01:00:00Z'
const assetInput=label=>({assetType:'vehicle',label,identifier:label,customerName:label+' customer',customerEmail:label.toLowerCase().replaceAll(' ','-')+'@example.test'})
const serviceMail=h=>h.messages.filter(m=>m.subject==='Your service reminder')
const current=async(h,kind,id)=>(await h.state()).records[kind].find(r=>r.id===id)
const jobFields=job=>({jobId:job.id,version:job.version})
const updateAsset=(h,asset,changes)=>h.command('asset.update',{...asset,...changes,assetId:asset.id})
const linkAsset=(h,asset,account)=>h.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:account.id,customerVersion:account.version,reason:'Customer confirmed the account relationship'})
const post=(h,fields)=>bookingPost(h,'/app/actions',fields,{cookie:h.owner})
const getPage=async(h,path)=>{const response=await h.request(path);assert.equal(response.status,200);return response.text()}
const queue=async h=>(await getPage(h,'/app/jobs')).split('id="service-reminders"')[1].split('</section>')[0]
const queueLink=rule=>'#service-reminder-'+rule.id

async function closeService(h,job){
 const quote=await authorise(h,await estimate(h,job))
 const updated=await current(h,'job',job.id)
 const work=await h.command('work.record',{...jobFields(updated),lineId:quote.revisions[0].lines[0].id,quantity:1})
 await qualityReady(h,work)
 return h.command('job.complete',jobFields(work))
}

async function approvalFields(h,rule){
 const asset=await current(h,'asset',rule.assetId)
 return {kind:'service',subjectId:rule.id,version:rule.version,assetVersion:asset.version,to:asset.customerEmail,
  consent:true,consentWordingVersion:'service-reminder-v1',consentedAt:'2026-10-20T19:30:00-04:00',
  captureChannel:'telephone',consentReference:'Customer call log '+rule.name,consentEvidence:'Customer requested one email for this service with a booking link.',
  timeZone:'UTC',allowedStart:1,allowedEnd:23}
}

export async function serviceReminderJourney(){
 const h=await installation({clock:beforeMidnight})
 try{
  await shopSetup(h)
  const roadster=assetInput('Roadster')
  const {asset,job}=await booking(h,{asset:await h.command('asset.create',{...roadster,customerEmail:''})})
  const originalReading=await h.command('reading.record',{...jobFields(job),stage:'out',unit:'miles',value:60000,observedAt:'2026-10-20T18:00:00Z'})
  const closed=await closeService(h,await current(h,'job',job.id))
  const calendar=await h.command('serviceInterval.save',{...jobFields(closed),name:'Annual service',dueDate:'2026-10-21',dueValue:70000})
  const mileage=await h.command('serviceInterval.save',{...jobFields(closed),name:'Mileage inspection',dueValue:61000})
  const unknown=await h.command('serviceInterval.save',{...jobFields(closed),name:'Metric check',unit:'km',dueValue:98000})
  await h.command('serviceInterval.save',{...jobFields(closed),name:'Incomplete trigger'},{status:400})
  assert.match(await getPage(h,'/app/jobs/'+closed.id),/No observed reading in this unit/)
  assert.match(await queue(h),/No service reminders awaiting approval/)
  await h.command('outreach.schedule',await approvalFields(h,calendar),{status:409})
  await h.cron(beforeMidnight)
  assert.equal(serviceMail(h).length,0)

  await h.setClock(afterMidnight)
  const {job:later}=await booking(h,{asset:await current(h,'asset',asset.id),startAt:'2026-10-21T08:00:00Z',endAt:'2026-10-21T09:00:00Z'})
  assert.ok((await queue(h)).includes(queueLink(calendar)),'The date alone puts a service in the due queue')
  assert.ok(!(await queue(h)).includes(queueLink(mileage)))
  const observed=await h.command('reading.record',{...jobFields(later),stage:'intake',unit:'miles',value:61200,observedAt:afterMidnight})
  const due=await queue(h)
  assert.ok(due.includes(queueLink(calendar))&&due.includes(queueLink(mileage)))
  assert.ok(!due.includes(queueLink(unknown)))
  await h.cron(afterMidnight)
  assert.equal(serviceMail(h).length,0,'Both due entries still need explicit approval')
  await h.command('outreach.schedule',await approvalFields(h,calendar),{status:409})
  await bookingService(h,{windows:[{startAt:'2026-10-22T16:00:00Z',endAt:'2026-10-22T19:00:00Z',bayId:'Reminder booking bay',technicianId:job.technicianId,skills:['inspection']}]})
  assert.match(await getPage(h,'/app/jobs/'+job.id),/Record the current customer email/)
  await updateAsset(h,await current(h,'asset',asset.id),{customerEmail:roadster.customerEmail})
  const fields=await approvalFields(h,calendar)
  const tech=await h.person('service-reminder-tech@example.test')
  await h.command('outreach.schedule',fields,{as:tech.cookie,status:403})
  await h.command('outreach.schedule',{...fields,consent:false},{status:422})
  await h.command('outreach.schedule',{...fields,to:'other-customer@example.test'},{status:422})
  assert.match(await getPage(h,'/app/jobs/'+job.id),/Approve service reminder email/)
  await h.stepUp()
  const denied=await post(h,{command:'outreach.schedule',...fields,consent:'no',returnTo:'service',jobId:job.id})
  assert.equal(denied.status,422)
  const submitted=await post(h,{command:'outreach.schedule',...fields,consent:'yes',returnTo:'service',jobId:job.id})
  assert.equal(submitted.status,303)
  assert.equal(submitted.headers.get('location'),'/app/jobs/'+job.id+'#mileage-service')
  const milesApproval=await h.command('outreach.schedule',{...await approvalFields(h,mileage),bookingUrl:'https://other.example.test/book'})
  assert.equal(milesApproval.trigger.readingId,observed.id)
  assert.equal(milesApproval.bookingUrl,h.origin+'/book')
  const dateApproval=(await h.state()).records.outreach.find(r=>r.subjectId===calendar.id)
  assert.equal(dateApproval.status,'pending')
  assert.equal(dateApproval.trigger.timeDue,true)
  assert.equal(dateApproval.trigger.distanceDue,false)
  assert.equal(dateApproval.permission.customerTime,fields.consentedAt)
  assert.equal(dateApproval.permission.customerName,asset.customerName)
  assert.equal(dateApproval.permission.recordedBy.id,job.technicianId)
  await h.command('outreach.schedule',fields,{status:409})

  const completion=await h.command('serviceInterval.save',{...jobFields(closed),name:'Completed service',dueDate:'2026-10-21'})
  const completedApproval=await h.command('outreach.schedule',await approvalFields(h,completion))
  const pendingJob=await current(h,'job',later.id)
  const report=job=>({...jobFields(job),intervalId:completion.id,itemVersion:completion.version})
  await h.command('serviceInterval.complete',report(pendingJob),{status:409})
  const unrelated=await booking(h,{asset:await h.command('asset.create',assetInput('Second car')),startAt:'2026-10-21T10:00:00Z',endAt:'2026-10-21T11:00:00Z'})
  await h.command('serviceInterval.complete',report(unrelated.job),{status:409})
  const laterClosed=await closeService(h,pendingJob)
  assert.equal((await post(h,{command:'serviceInterval.complete',...report(laterClosed)})).status,303)

  const contact=await h.command('contact.save',{name:'Fleet manager',email:'fleet-manager@example.test',communication:'none'})
  const accountFields={contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'unknown'}
  const optedOutAccount=await h.command('customer.save',{...accountFields,name:'Original fleet',kind:'fleet'})
  const otherAccount=await h.command('customer.save',{...accountFields,name:'Other fleet',kind:'fleet'})
  const otherVehicle=await linkAsset(h,await current(h,'asset',unrelated.asset.id),optedOutAccount)
  const otherRule=await h.command('serviceInterval.save',{...jobFields(unrelated.job),name:'Related fleet service',dueDate:'2026-10-21'})
  const otherApproval=await h.command('outreach.schedule',await approvalFields(h,otherRule))
  const suppressed=[]
  let optOutVehicle,optOutApproval
  for(const [label,hour,command,details,reason] of [
   ['Sold car',12,'coverage.transfer',{reason:'Customer reported sale at the counter'},'Vehicle sold or returned'],
   ['Opted out car',14,'serviceInterval.optOut',{evidence:'Customer asked the shop to stop service reminders'},'Customer opted out of service reminders'],
  ]){
   let vehicle=await h.command('asset.create',assetInput(label))
   if(command==='serviceInterval.optOut')vehicle=await linkAsset(h,vehicle,optedOutAccount)
   const booked=await booking(h,{asset:vehicle,startAt:`2026-10-21T${hour}:00:00Z`,endAt:`2026-10-21T${hour+1}:00:00Z`})
   const rule=await h.command('serviceInterval.save',{...jobFields(booked.job),name:label+' service',dueDate:'2026-10-21'})
   const approval=await h.command('outreach.schedule',await approvalFields(h,rule))
   vehicle=await current(h,'asset',vehicle.id)
   assert.equal((await post(h,{command,assetId:vehicle.id,version:vehicle.version,jobId:booked.job.id,returnTo:'service',...details})).status,303)
   await h.command('outreach.schedule',await approvalFields(h,rule),{status:409})
   if(command==='coverage.transfer'){
    await updateAsset(h,await current(h,'asset',vehicle.id),{customerEmail:'corrected-sold@example.test'})
    await h.command('serviceInterval.save',{...jobFields(booked.job),name:'Another service on sold vehicle',dueDate:'2026-10-21'},{status:409})
   }else{
    optOutVehicle=vehicle.id
    optOutApproval=approval.id
   }
   suppressed.push([approval,reason])
  }
  assert.equal(otherVehicle.customerAccountId,optedOutAccount.id)
  await h.command('outreach.schedule',await approvalFields(h,otherRule),{status:409})
  suppressed.push([otherApproval,'Customer opted out of service reminders'])

  const corrected=await h.command('serviceInterval.save',{...jobFields(closed),name:'Corrected mileage',dueValue:61100})
  const correctedApproval=await h.command('outreach.schedule',await approvalFields(h,corrected))
  // Correct the earlier intake; the genuine later out observation still supports the mileage reminder.
  await h.command('reading.record',{...jobFields(laterClosed),stage:'out',unit:'miles',value:61050,observedAt:afterMidnight})
  const observedJob=await current(h,'job',later.id)
  await h.command('reading.record',{...jobFields(observedJob),stage:'intake',unit:'miles',value:61000,observedAt:afterMidnight,corrects:observed.id,reason:'Source odometer photo confirms the corrected reading'})
  assert.equal(originalReading.value,60000)

  await h.cron(afterMidnight)
  assert.equal(serviceMail(h).length,0,'Quiet hours withhold approved mail')
  const backup=await archive(h),fresh=await installation({clock:afterMidnight,bindings:{OWNER_EMAIL:'service-reminder-restore@example.test'}})
  try{
   await restore(fresh,backup)
   const restored=(await fresh.state()).records,source=(await h.state()).records
   for(const kind of ['asset','serviceInterval','outreach'])assert.deepEqual(restored[kind],source[kind],kind+' restores every field')
   const db=await fresh.mf.getD1Database('DB')
   assert.equal((await db.prepare('SELECT count(*) AS count FROM mallet_outreach_authority').first()).count,0)
   await fresh.cron(allowedTime)
   assert.equal(serviceMail(fresh).length,0,'Restored approvals carry history without local send authority')
   assert.deepEqual((await fresh.state()).records.outreach,source.outreach,'Cron leaves restored approval history intact')
   await shopSetup(fresh)
   assert.match(await getPage(fresh,'/app/jobs/'+job.id),/Historical approval/)
  }finally{await fresh.close()}

  await h.restart()
  await Promise.all([h.cron(allowedTime),h.cron(allowedTime)])
  await h.cron('2026-10-21T01:15:00Z')
  const messages=serviceMail(h)
  assert.equal(messages.length,2)
  for(const [name,row] of [['Annual service',dateApproval],['Mileage inspection',milesApproval]]){
   const mail=messages.find(m=>m.text.startsWith(name+' is due'))
   assert.ok(mail,name+' reached the mail sink once')
   assert.deepEqual(mail.to,[roadster.customerEmail])
   assert.match(mail.html,/<a href="https:\/\/[^"]+\/book">/)
   assert.equal((await current(h,'outreach',row.id)).status,'accepted')
  }
  const bookingLink=new URL(messages[0].text.match(/https:\/\/\S+/)[0])
  assert.equal(bookingLink.origin,h.origin)
  const bookingPage=await h.request(bookingLink.pathname,{as:''})
  assert.equal(bookingPage.status,200)
  assert.match(await bookingPage.text(),/Hold this time/)
  for(const [approval,reason] of [[completedApproval,'Service completed'],[correctedApproval,'Service is no longer due'],...suppressed]){
   const outcome=await current(h,'outreach',approval.id)
   assert.equal(outcome.status,'stopped')
   assert.equal(outcome.stopReason,reason)
  }
  await linkAsset(h,await current(h,'asset',optOutVehicle),otherAccount)
  const nextExport=await h.command('customer.export',{customerId:otherAccount.id})
  assert.ok(!(nextExport.records.outreach??[]).some(r=>r.id===optOutApproval))
  assert.deepEqual(nextExport.records.asset.find(a=>a.id===optOutVehicle).serviceOptOuts,[])
  const originalExport=await h.command('customer.export',{customerId:optedOutAccount.id})
  assert.ok(originalExport.records.outreach.some(r=>r.id===optOutApproval))
  const admin=await h.person('reminder-advisor@example.test','admin')
  const adminState=(await h.state({as:admin.cookie})).records
  assert.equal(adminState.outreach,undefined)
  assert.equal(adminState.asset.find(a=>a.id===optOutVehicle).serviceOptOuts,undefined)

  const survivor=await h.command('customer.save',{...accountFields,name:'Surviving original fleet',kind:'fleet'})
  const merge={sourceId:optedOutAccount.id,sourceVersion:optedOutAccount.version,targetId:survivor.id,targetVersion:survivor.version,
   reason:'Duplicate account confirmed',identityEvidence:'Matching fleet registration',consentEvidence:'Fleet manager confirmed the merge'}
  const preview=await h.command('customer.mergePreview',merge)
  await h.command('customer.merge',{...merge,previewHash:preview.previewHash})
  const afterMerge=await h.command('serviceInterval.save',{...jobFields(unrelated.job),name:'Surviving fleet service',dueDate:'2026-10-21'})
  await h.command('outreach.schedule',await approvalFields(h,afterMerge),{status:409})
  assert.match(await getPage(h,'/app/jobs/'+job.id),/Handed to the mail provider/)
 }finally{await h.close()}
}
