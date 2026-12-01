import assert from 'node:assert/strict'
import {archive,installation,restore} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'
import {noticeAt,statusFixture} from './status-notices-journey.mjs'

export async function repairMessagesJourney(){
 let reject=false
 const h=await installation({mailService:async message=>reject&&message.subject==='Your repair: diagnosis'?Response.json({error:'synthetic-mallet-message-rejected'},{status:422}):Response.json({id:'synthetic-mallet-message-accepted'})})
 try{
  const f=await statusFixture(h)
  await f.diagnosis()
  const path=job=>'/app/jobs/'+job.id+'/notifications'
  const history=async(job,query='',from=h)=>{
   const result=await from.request(path(job)+'/history.json'+(query?'?'+new URLSearchParams({q:query}):''))
   assert.equal(result.status,200)
   assert.match(result.headers.get('content-disposition'),/^attachment/)
   assert.equal(result.headers.get('cache-control'),'no-store')
   const transcript=await result.json()
   assert.equal(transcript.jobId,job.id)
   return transcript.messages
  }
  const first='Phone us for the first workshop findings.',second='Please ask the front desk for the updated findings.'
  const save={jobId:f.job.id,kind:'diagnosis',templateVersion:'diagnosis-v1',wording:first}
  const advisor=await h.person('message-advisor@example.test','admin')
  await h.command('statusNotice.saveTemplate',save,{as:advisor.cookie,status:403})
  const unconfirmedOwner=await h.signInAs('owner@example.test')
  await h.command('statusNotice.saveTemplate',save,{as:unconfirmedOwner,status:403})
  const v2=await h.command('statusNotice.saveTemplate',save)
  assert.equal(v2.templateVersion,'diagnosis-v2')
  assert.equal((await h.state({as:advisor.cookie})).records.statusTemplate,undefined)
  assert.equal((await h.request(path(f.job)+'/history.json',{as:advisor.cookie})).status,403)
  assert.equal((await h.request(path(f.job)+'/history.json',{as:''})).status,303)
  assert.equal((await h.request(path({id:'unknown-repair'})+'/history.json')).status,404)
  const stale=await h.command('statusNotice.approve',await f.approval('diagnosis',{customerText:first}),{status:409})
  assert.equal(stale.error,'NOTICE_TEMPLATE')
  const old=await f.approve('diagnosis',{templateVersion:v2.templateVersion,customerText:first})
  const [pending]=await history(f.job)
  assert.equal(pending.status,'pending')
  const v3=await h.command('statusNotice.saveTemplate',{...save,templateVersion:v2.templateVersion,wording:second})
  assert.equal(v3.templateVersion,'diagnosis-v3')
  assert.deepEqual(await history(f.job),[pending],'Editing the shop template leaves the pending approval intact')
  assert.equal((await h.command('statusNotice.saveTemplate',save,{status:409})).error,'NOTICE_TEMPLATE')
  await h.cron(noticeAt(f.base,.1))
  const [accepted]=await history(f.job,'FIRST workshop')
  assert.equal(accepted.status,'accepted')
  assert.equal(accepted.id,old.id)
  assert.equal(accepted.templateVersion,v2.templateVersion)
  assert.equal(accepted.template.wording,first)
  assert.equal(accepted.providerReference,'synthetic-mallet-message-accepted')
  assert.equal(accepted.subject,h.messages.at(-1).subject)
  assert.equal(accepted.content,h.messages.at(-1).text)
  assert.equal(accepted.policy.timeZone,'UTC')
  assert.equal(accepted.permission.evidence,f.consent.sourceEvidence)
  assert.match(await (await h.request(path(f.job)+'?q=workshop')).text(),/first workshop findings/)
  assert.deepEqual(await history(f.job,second),[])

  const asset=await h.command('asset.create',{customerName:'Harbor Cycles',customerEmail:'harbor@example.test',label:'Gravel bike',identifier:'BIKE-MSG-004'})
  const other=await statusFixture(h,{asset,days:2})
  await other.diagnosis()
  assert.deepEqual(await history(other.job),[],'Another repair has its own transcript')
  assert.match(await (await h.request(path(other.job))).text(),/updated findings/)
  const now={templateVersion:v3.templateVersion,customerText:second,sendMode:'now',dueAt:''}
  const quiet=await h.command('statusNotice.approve',await other.approval('diagnosis',{...now,allowedStart:(other.hour+2)%24,allowedEnd:(other.hour+8)%24}),{status:409})
  assert.equal(quiet.error,'NOTICE_QUIET_HOURS')
  reject=true
  const failed=await other.approve('diagnosis',now)
  assert.equal(failed.status,'failed','Send now reaches the controlled mail edge before the command returns')
  assert.equal(failed.content,h.messages.at(-1).text)
  assert.equal(h.messages.at(-1).text.includes(second),true)
  assert.deepEqual(h.messages.at(-1).to,[asset.customerEmail])
  const [failure]=await history(other.job,'failed')
  assert.equal(failure.templateVersion,v3.templateVersion)
  assert.equal(failure.status,'failed')
  assert.deepEqual(await history(f.job),[accepted],'The new send leaves the earlier wording and provider outcome intact')
  assert.deepEqual(await history(other.job,first),[])

  const quote=await other.prepare(),plan=await other.parts(quote)
  await other.ready(quote,plan)
  await other.approve('ready',{dueAt:noticeAt(other.base,1)})
  const withdrawal='Customer asked in person to stop repair-status emails.'
  await h.command('statusNotice.withdraw',{jobId:other.job.id,consentId:other.consent.id,version:other.consent.version,reason:withdrawal})
  const activeConsent=(await h.state()).records.statusConsent.find(c=>c.id===other.consent.id)
  const before=h.messages.length
  for(const sendMode of ['now','scheduled']){
   const refused=await h.command('statusNotice.approve',await other.approval('pickup',{sendMode,version:activeConsent.version}),{status:409})
   assert.equal(refused.error,'NOTICE_CONSENT')
  }
  assert.equal(h.messages.length,before,'Neither refusal reaches the provider')
  await h.restart()
  await h.cron(noticeAt(other.base,1.1))
  assert.equal(h.messages.length,before,'Withdrawal blocks the queued handoff and cron never retries send now')
  const [stopped]=await history(other.job,'stopped')
  assert.equal(stopped.status,'stopped')
  assert.equal(stopped.claimedAt,null)
  assert.equal(stopped.withdrawal.reason,withdrawal)
  assert.equal(stopped.stoppedBy.id,other.owner.id)
  assert.deepEqual(await history(f.job),[accepted])

  const backup=await archive(h),recovered=await installation({bindings:{OWNER_EMAIL:'destination-owner@example.test'}})
  try{
   assert.equal((await h.request(path(f.job)+'/history.json',{as:recovered.owner})).status,303)
   assert.equal((await recovered.state()).records.statusTemplate,undefined)
   await restore(recovered,backup)
   await shopSetup(recovered)
   assert.deepEqual(await history(f.job,'',recovered),[accepted])
   assert.deepEqual(await history(other.job,'',recovered),await history(other.job))
   assert.deepEqual((await recovered.state()).records.statusTemplate,(await h.state()).records.statusTemplate)
  }finally{await recovered.close()}
 }finally{await h.close()}
}

export async function statusClaimRecoveryJourney(){
 const entered=Promise.withResolvers(),reply=Promise.withResolvers()
 const h=await installation({mailService:async message=>{
  if(message.subject!=='Your repair: ready')return Response.json({id:'synthetic-mallet-test-mail'})
  entered.resolve()
  return reply.promise
 }})
 try{
  const f=await statusFixture(h),quote=await f.prepare(),plan=await f.parts(quote)
  await f.ready(quote,plan)
  const path='/app/jobs/'+f.job.id+'/notifications'
  const sending=f.approve('ready',{sendMode:'now',dueAt:''})
  let backup,claimed
  try{
   await Promise.race([entered.promise,sending.then(()=>assert.fail('Send now finished before reaching the mail fixture'))])
   claimed=(await h.state()).records.statusNotice[0]
   assert.equal(claimed.status,'claimed','The claim persists before the provider returns')
   await h.command('statusNotice.resolve',{jobId:f.job.id,id:claimed.id,version:claimed.version,reason:'Provider result is still pending'},{status:409})
   backup=await archive(h)
   await h.command('statusNotice.withdraw',{jobId:f.job.id,consentId:f.consent.id,version:f.consent.version,reason:'Customer withdrew while the provider handoff was in flight'})
  }finally{
   reply.resolve(Response.json({id:'synthetic-mallet-ready-accepted'}))
   await sending.catch(()=>{})
  }
  const outcome=await sending
  assert.equal(outcome.status,'accepted')
  assert.equal(outcome.providerReference,'synthetic-mallet-ready-accepted')
  assert.equal(outcome.withdrawalConsentId,f.consent.id,'An in-flight provider result keeps the recorded withdrawal')
  const fresh=await installation()
  try{
   await restore(fresh,backup)
   await shopSetup(fresh)
   await fresh.cron(noticeAt(f.base,4))
   const records=(await fresh.state()).records
   assert.deepEqual(records.statusNotice,[claimed])
   assert.equal((records.subtask??[]).filter(t=>t.kind==='pickup-followup').length,0)
   assert.equal(fresh.messages.length,0)
   assert.match(await (await fresh.request(path)).text(),/Historical send claim. No provider outcome was recorded./)
  }finally{await fresh.close()}
 }finally{await h.close()}
}
