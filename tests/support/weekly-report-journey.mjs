import assert from 'node:assert/strict'
import {archive,assetInput,authorise,booking,installation,restore,run} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'
import {qualityReady} from './quality-ready.mjs'
import {csvRecords} from './report-csv.mjs'
import {localHttps} from './local-https.mjs'
import {totpCode} from './second-factor.mjs'

const page='/app/reports/weekly',api='/api/mallet/reports/weekly'
const relayUrl='https://managed-mail.example.test/send'

export function weeklyReportJourney(){
 const relayMessages=[]
 return run(h=>checkWeeklyReport(h,relayMessages),{
  clock:'2026-10-25T20:00:00Z',secureNetwork:true,
  outboundService:async request=>{
   assert.equal(request.url,relayUrl)
   assert.equal(request.method,'POST')
   const message=await request.json()
   relayMessages.push(message)
   return relayMessages.length===1?Response.json({messageId:'<weekly@example.test>'},{status:202}):new Response(null,{status:503})
  }
 })
}

async function checkWeeklyReport(harness,relayMessages){
 let ownerSession=harness.owner
 const call=(path,body,options)=>harness.api(path,body,{as:ownerSession,...options})
 const h={...harness,get mf(){return harness.mf},get owner(){return ownerSession},api:call,
  command:(command,input,options)=>call('/api/mallet/commands',{command,input},options),state:()=>call('/api/mallet/state'),
  request:(path,options)=>harness.request(path,{as:ownerSession,...options})}
 await shopSetup(h)
 const owner=(await h.state()).actor,reviewer=await h.person('weekly-advisor@example.test','admin'),tech=await h.person('weekly-tech@example.test')
 const ownerTech={id:owner.id,cookie:h.owner}
 const book=async(n,technicianId,startAt,endAt)=>{
  const asset=await h.command('asset.create',assetInput(`WEEK-${n}`))
  return (await booking(h,{asset,technicianId,startAt,endAt,bayId:`Bay ${n}`})).job
 }
 const job=async id=>(await h.state()).records.job.find(row=>row.id===id)
 const promise=async(ro,pickupAt)=>h.command('promise.set',{jobId:ro.id,version:(await job(ro.id)).version,pickupAt,reason:'Pickup agreed at the counter'})
 const quote=async(ro,quantity,unitCents)=>authorise(h,await h.command('estimate.prepare',{jobId:ro.id,version:(await job(ro.id)).version,lines:[{kind:'labor',description:'Brake service',quantity,unitCents}]}))
 const finish=async(ro,q,technician)=>{
  const line=q.revisions[0].lines[0]
  await h.command('work.record',{jobId:ro.id,version:(await job(ro.id)).version,estimateId:q.id,revision:1,lineId:line.id,quantity:line.quantity},{as:technician.cookie})
  const current=await job(ro.id)
  await qualityReady(h,current,{technician,reviewer})
  const completed=await h.command('job.complete',{jobId:ro.id,version:current.version})
  const invoice=await h.command('invoice.prepare',{jobId:ro.id,version:completed.version})
  await h.command('invoice.approve',{invoiceId:invoice.id,version:invoice.version})
 }
 const startTimer=async(ro,technician)=>{
  await h.command('time.clockIn',{},{as:technician.cookie})
  await h.command('time.start',{jobId:ro.id,version:(await job(ro.id)).version,category:'billable'},{as:technician.cookie})
 }
 const stopTimer=async(ro,technician)=>{
  await h.command('time.pause',{jobId:ro.id},{as:technician.cookie})
  await h.command('time.clockOut',{},{as:technician.cookie})
 }

 const early=await book(1,owner.id,'2026-10-26T03:00:00Z','2026-10-26T07:00:00Z')
 await promise(early,'2026-10-26T07:00:00Z')
 await h.setClock('2026-10-26T03:00:00Z')
 await startTimer(early,ownerTech)
 await h.setClock('2026-10-26T06:00:00Z')
 await stopTimer(early,ownerTech)
 await finish(early,await quote(early,1.5,10000),ownerTech)
 const late=await book(2,tech.id,'2026-11-01T19:00:00Z','2026-11-01T22:00:00Z')
 await promise(late,'2026-11-01T22:00:00Z')
 const lateQuote=await quote(late,0.5,20000)
 const next=await book(3,tech.id,'2026-11-02T04:30:00Z','2026-11-02T06:00:00Z')

 assert.match(await (await h.request('/app/jobs')).text(),/href="\/app\/reports\/weekly"/)
 await h.api(api,undefined,{as:'',status:401})
 for(const operator of [reviewer,tech]){
  await h.api(api,undefined,{as:operator.cookie,status:403})
  assert.equal((await h.request(page,{as:operator.cookie})).status,403)
 }
 const consent={report:'weekly',active:true,consent:true,evidence:'Owner consents to one weekly report to their account email.'}
 await h.command('reportFilter.schedule',consent,{as:reviewer.cookie,status:403})
 await h.command('reportFilter.schedule',consent,{status:403})
 await h.command('reportFilter.schedule',{...consent,consent:false},{status:409})
 const {secret}=await h.stepUp()
 const form=async fields=>h.mf.dispatchFetch(h.origin+'/app/actions',{method:'POST',redirect:'manual',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields)})
 const enabled=await form({command:'reportFilter.schedule',report:'weekly',active:'yes',consent:'yes',evidence:consent.evidence})
 assert.equal(enabled.status,303)
 assert.equal(enabled.headers.get('location'),page)
 const schedule=(await h.state()).records.reportFilter.find(f=>f.report==='weekly')
 assert.equal(schedule.schedule.nextAt,'2026-11-02T05:00:00.000Z','The first due time crosses the end of daylight saving')

 const advanceClock=async at=>{
  await h.setClock(at)
  ownerSession=ownerTech.cookie=await h.signInAs('owner@example.test')
  await h.api('/api/mallet/security/verify/totp',{code:totpCode(secret,Date.parse(at))})
  reviewer.cookie=await h.signInAs('weekly-advisor@example.test')
  tech.cookie=await h.signInAs('weekly-tech@example.test')
 }
 await advanceClock('2026-11-02T04:30:00Z')
 await finish(late,lateQuote,tech)
 await startTimer(next,tech)
 const emails=()=>h.messages.filter(message=>message.subject.startsWith('Weekly shop report'))
 await h.cron('2026-11-02T04:59:59Z')
 assert.equal(emails().length,0,'Sunday UTC rollover does not close the New York shop week')
 await h.api(api+'?week=2026-10-26',undefined,{status:400})
 await h.setClock('2026-11-02T05:15:00Z')
 await Promise.all([h.cron('2026-11-02T05:00:00Z'),h.cron('2026-11-02T05:00:00Z')])
 assert.equal(emails().length,1,'Concurrent ticks and a delayed first tick hand off the completed week once')
 const first=await h.api(api)
 assert.deepEqual(first.period,{from:'2026-10-26',to:'2026-11-01',timeZone:'America/New_York'})
 assert.deepEqual(first.sales,{completedVehicleCount:2,invoicedRepairCount:2,completedWithoutApprovedInvoice:0,netSalesCents:25000,salesTaxCents:0,grossSalesCents:25000,averageRepairOrderCents:12500})
 assert.deepEqual(first.promises,{onTime:1,total:2,rateTenths:500})
 assert.deepEqual(first.technicianTotals,{soldMilliHours:2000,billableMs:9000000,jobMs:9000000,efficiencyTenths:800})
 assert.equal(first.completedRepairs.find(row=>row.jobId===early.id).promise.completionVarianceMs,-3600000)
 assert.equal(first.completedRepairs.find(row=>row.jobId===late.id).promise.completionVarianceMs,23400000)
 assert.deepEqual(new Set(first.technicians.flatMap(row=>row.repairs.map(repair=>repair.jobId))),new Set([early.id,late.id,next.id]))
 assert.doesNotMatch(JSON.stringify(first),/payCents|centsPerHour/)
 const html=await (await h.request(page)).text()
 for(const label of ['Car count','Average repair order','Net sales','On-time pickup promises','Technician hours','Turn off weekly email','Handed to the mail provider'])assert.ok(html.includes(label),label)
 assert.match(html,/\$125\.00/)
 assert.match(html,/datetime="2026-11-02T05:15:00.000Z"/)
 for(const ro of [early,late,next]){
  const url='/app/jobs/'+ro.id
  assert.ok(html.includes(`href="${url}"`))
  assert.equal((await h.request(url)).status,200)
 }
 const [email]=emails()
 assert.deepEqual(email.to,['owner@example.test'])
 assert.match(email.text,/On-time pickup promises: 1 of 2 \(50\.0%\)/)
 const linkedWeek=page+'?week=2026-10-26',navigation={'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document'}
 const navigate=(path,headers=navigation,cookie=h.owner)=>localHttps(h.origin+path,{headers:{...headers,cookie}})
 assert.ok(email.html.includes(h.origin+linkedWeek))
 assert.equal((await navigate(linkedWeek)).status,200)
 assert.equal((await navigate('/app/jobs/'+early.id)).status,200)
 assert.equal((await navigate(linkedWeek,{...navigation,'sec-fetch-dest':'iframe'})).status,403)
 assert.equal(new URL((await navigate(linkedWeek,navigation,'')).headers.get('location'),h.origin).searchParams.get('returnTo'),linkedWeek)
 assert.equal(email.attachments[0].filename,'mallet-weekly-2026-10-26.csv')
 const csv=csvRecords(Buffer.from(email.attachments[0].content,'base64').toString('utf8'))
 const metric=(record,key)=>csv.find(row=>row.Record===record&&row.Metric===key)?.Value
 assert.equal(metric('summary','netSalesCents'),'25000')
 assert.equal(metric('summary','averageRepairOrderCents'),'12500')
 assert.equal(metric('summary','billableMs'),'9000000')
 for(const ro of [early,late,next])assert.ok(csv.some(row=>row.JobURL===h.origin+'/app/jobs/'+ro.id))
 await h.restart()
 await h.cron('2026-11-02T05:30:00Z')
 assert.equal(emails().length,1,'Restart does not replay a claimed week')
 await advanceClock('2026-11-02T05:30:00Z')
 await stopTimer(next,tech)
 await finish(next,await quote(next,1,6000),tech)

 await h.cron('2026-11-09T04:59:59Z')
 assert.equal(emails().length,1)
 await advanceClock('2026-11-09T05:00:00Z')
 await h.cron('2026-11-09T05:00:00Z')
 await h.cron('2026-11-09T05:15:00Z')
 assert.equal(emails().length,2,'The second local Monday is due at midnight, independent of last week’s delayed tick')
 assert.match(emails()[1].subject,/2026-11-02 to 2026-11-08/)
 assert.match(emails()[1].text,/Net sales: \$60\.00/)
 const second=await h.api(api)
 assert.deepEqual(second.completedRepairs.map(row=>row.jobId),[next.id])
 assert.deepEqual(second.promises,{onTime:0,total:0,rateTenths:null})
 assert.deepEqual(second.technicianTotals,{soldMilliHours:1000,billableMs:1800000,jobMs:1800000,efficiencyTenths:2000})
 const receipts=(await h.state()).records.reportDelivery.sort((a,b)=>a.weekFrom.localeCompare(b.weekFrom))
 assert.deepEqual(receipts.map(r=>[r.weekFrom,r.status]),[['2026-10-26','accepted'],['2026-11-02','accepted']])
 assert.equal(receipts[0].dueAt,'2026-11-02T05:00:00.000Z')
 assert.equal(receipts[0].at,'2026-11-02T05:15:00.000Z','A delayed cron records the actual attempt time')
 for(const receipt of receipts){assert.match(receipt.contentHash,/^[a-f0-9]{64}$/);assert.equal(receipt.content,undefined)}

 const backup=await archive(h),restored=await installation({clock:'2026-11-09T05:00:00Z'})
 try{
  await restore(restored,backup)
  const readReportHistory=async h=>(await (await h.mf.getD1Database('DB')).prepare("SELECT kind,id,revision,value FROM mallet_records WHERE kind IN ('reportFilter','reportDelivery') ORDER BY kind,id").all()).results
  assert.deepEqual(await readReportHistory(restored),await readReportHistory(h),'Restore preserves exact schedule and delivery evidence')
  await restored.cron('2026-11-16T05:00:00Z')
  assert.equal(restored.messages.length,0,'Archived weekly consent does not grant delivery authority')
  assert.deepEqual((await restored.api(api)).sales,second.sales)
 }finally{await restored.close()}

 const scheduleForm=(state,fields)=>form({command:'reportFilter.schedule',report:'weekly',filterId:state.id,version:String(state.version),evidence:consent.evidence,...fields})
 const activate=state=>scheduleForm(state,{active:'yes',consent:'yes'})
 const getSchedule=async()=>(await h.state()).records.reportFilter.find(f=>f.report==='weekly')
 const disabled=await scheduleForm(schedule,{evidence:'Owner turns weekly email off.'})
 assert.equal(disabled.headers.get('location'),page)
 assert.match(await (await h.request(page)).text(),/Enable weekly email/)
 const reenabled=await activate(await getSchedule())
 assert.equal(reenabled.status,303)
 const zoneVersion=(await h.state()).records.promiseSettings?.[0]?.version??0
 const zone=await h.command('promise.timeZone',{timeZone:'America/Chicago',reason:'Review the weekly reporting boundary',settingsVersion:zoneVersion})
 await h.command('promise.timeZone',{timeZone:'America/New_York',reason:'Restore the original shop time zone',settingsVersion:zone.version})
 await h.cron('2026-11-16T05:00:00Z')
 assert.equal(emails().length,2,'Returning to the old zone cannot reactivate the old consent')
 assert.match(await (await h.request(page)).text(),/Enable weekly email/)

 await advanceClock('2026-11-16T05:05:00Z')
 await h.configure({MAIL_PROVIDER:'rer',MAIL_RELAY_URL:relayUrl})
 assert.equal((await activate(await getSchedule())).status,303)
 const managed=await book(4,owner.id,'2026-11-16T07:00:00Z','2026-11-16T09:00:00Z')
 await finish(managed,await quote(managed,1,8500),ownerTech)
 await advanceClock('2026-11-23T05:00:00Z')
 await h.cron('2026-11-23T05:00:00Z')
 await h.cron('2026-11-23T05:15:00Z')
 assert.equal(relayMessages.length,1)
 const [managedEmail]=relayMessages
 const download=page+'?week=2026-11-16&format=csv'
 assert.equal(managedEmail.to,'owner@example.test')
 assert.equal(managedEmail.attachments,undefined)
 assert.ok(managedEmail.text.includes(h.origin+download))
 assert.match(managedEmail.text,/Net sales: \$85\.00/)
 const attachment=await navigate(download)
 assert.equal(attachment.status,200)
 assert.equal(attachment.headers.get('content-disposition'),'attachment; filename="mallet-weekly-2026-11-16.csv"')
 assert.ok(csvRecords(await attachment.text()).some(row=>row.JobURL===h.origin+'/app/jobs/'+managed.id))
 assert.equal((await navigate(download,navigation,tech.cookie)).status,403)
 assert.equal(new URL((await navigate(download,navigation,'')).headers.get('location'),h.origin).searchParams.get('returnTo'),download)

 await advanceClock('2026-11-30T05:05:00Z')
 await h.cron('2026-11-30T05:00:00Z')
 await h.cron('2026-11-30T05:15:00Z')
 await h.cron('2026-12-07T05:00:00Z')
 assert.equal(relayMessages.length,2,'An uncertain relay response disables the schedule without retry or later mail')
 const afterFailure=await (await h.request(page)).text()
 assert.match(afterFailure,/Uncertain handoff; future delivery disabled/)
 assert.match(afterFailure,/Enable weekly email/)
}
