import {activeReadings,serviceOptedOut,serviceRecipient,serviceReminderStop,serviceReminderStopCheck,serviceTrigger,soldAsset} from '../mileage'
import {SERVICE_CAPTURE_CHANNELS,SERVICE_PERMISSION,SERVICE_SUBJECT,SERVICE_WORDING_VERSION,serviceBookingOpen,serviceMessage,serviceSchedule} from '../service-reminders'
import type {Row,State} from '../model'
import {area,box,e,field,form,linkRow,rows,select,when} from './common'

export function serviceReminderQueue(state:State) {
 const now=new Date().toISOString(),assets=new Map(rows(state,'asset').map(a=>[a.id,a]))
 const approvals=new Set(rows(state,'outreach').filter(r=>r.kind==='service').map(r=>r.subjectId))
 const stop=serviceReminderStopCheck(state)
 const candidates=rows(state,'serviceInterval').filter(rule=>!approvals.has(rule.id)&&!stop(rule,assets.get(rule.assetId)))
 const readingsByAsset=new Map<string,Row[]>()
 for(const rule of candidates)if(rule.dueValue!=null)readingsByAsset.set(rule.assetId,[])
 if(readingsByAsset.size)for(const reading of rows(state,'reading'))readingsByAsset.get(reading.assetId)?.push(reading)
 for(const [id,readings] of readingsByAsset)readingsByAsset.set(id,activeReadings(readings))
 const due=candidates.flatMap(rule=>{
  const asset=assets.get(rule.assetId)
  if(!asset)return []
  const trigger=serviceTrigger(state,rule,now,readingsByAsset.get(rule.assetId)??[])
  if(!trigger.timeDue&&!trigger.distanceDue)return []
  const reason=[trigger.timeDue?'Date due':'',trigger.distanceDue?'Observed reading threshold reached':''].filter(Boolean).join(' · ')
  return [linkRow(`/app/jobs/${rule.jobId}#service-reminder-${rule.id}`,rule.name,`${e(asset.label)} · ${e(reason)}`)]
 })
 return box('Service reminders due',due.length?`<ul class="list">${due.join('')}</ul>`:'<p>No service reminders awaiting approval.</p>',{id:'service-reminders'})
}

export function serviceReminderActions(state:State,job:Row,rule:Row,asset:Row,owner:boolean,localApprovals:ReadonlySet<string>) {
 const completion=job.completedAt&&job.completedAt>=rule.at&&!rule.completion
  ?form('serviceInterval.complete','','Record this service completed on this visit',{jobId:job.id,version:job.version,intervalId:rule.id,itemVersion:rule.version}):''
 const history=owner&&serviceSchedule(state,rule.id)
 const stop=serviceReminderStop(state,rule,asset)
 const notice=stop?`<p>${e(stop)}.</p>`:''
 if(history){
  const labels:Record<string,string>={pending:'Approved and queued',claimed:'Handoff started',accepted:'Handed to the mail provider',development:'Saved to the development outbox',stopped:'Stopped',skipped:'Skipped',failed:'Handoff failed',uncertain:'Handoff uncertain'}
  const reason=history.stopReason||history.outcomeReason
  const active=['pending','claimed'].includes(history.status),historical=active&&!localApprovals.has(history.id)
  return notice+`<p>${e(historical?'Historical approval':labels[history.status])}${reason?' · '+e(reason):''}. ${['failed','uncertain'].includes(history.status)?'No automatic retry.':''}</p>
   <details><summary>Email and permission record</summary><p>To ${e(history.to)} · approved by ${e(history.by.name)} · ${when(history.at)}</p>
   <p>${e(history.subject)}<br>${e(history.content).replaceAll('\n','<br>')}</p><p>Permission source ${e(history.permission?.reference)} · ${e(history.permission?.captureChannel)} · ${e(history.permission?.customerTime)}</p>
   <p>${e(history.permission?.evidence)}</p>${history.outcomeAt?`<p>Outcome ${when(history.outcomeAt)} · ${e(history.provider)} ${e(history.providerReference)}</p>`:''}</details>`
   +(history.status==='pending'&&!historical&&!stop?form('outreach.stop',field('Stop reason','reason','text','','required'),'Stop email',{id:history.id,version:history.version,jobId:job.id,returnTo:'service'}):'')+completion
 }
 if(!owner||stop||!rule.timeDue&&!rule.distanceDue)return notice+completion
 if(!serviceBookingOpen(state))return '<p><a href="/app/bookings">Publish an online appointment service</a> before approving this email.</p>'+completion
 const to=serviceRecipient(asset)
 if(!to)return '<p>Record the current customer email before approving a reminder.</p>'+completion
 const fields=`<p>To ${e(to)}<br>${e(SERVICE_SUBJECT)}<br>${e(serviceMessage(rule.name,asset.label)).replaceAll('\n','<br>')} /book</p><p>Customer permission wording: ${e(SERVICE_PERMISSION)}</p>
  ${field('Customer permission time with UTC offset','consentedAt','text','','required')}
  ${select('Permission capture channel','captureChannel',SERVICE_CAPTURE_CHANNELS.map(channel=>[channel,channel.replaceAll('-',' ')]))}
  ${field('Permission source reference','consentReference','text','','required maxlength="200"')}
  ${area('Customer email consent evidence','consentEvidence','','required maxlength="2000"')}
  <label><input type="checkbox" name="consent" value="yes" required> The customer explicitly requested this one email.</label>
  <div class="fields">${field('Recipient timezone','timeZone','text','','required placeholder="America/New_York"')}
  ${field('First allowed hour','allowedStart','number',9,'required min="0" max="23"')}
  ${field('Last allowed hour (exclusive)','allowedEnd','number',18,'required min="0" max="23"')}</div><p>The email is queued for the next allowed time and expires in 31 days.</p>`
 return `<details><summary>Approve service reminder email</summary>${form('outreach.schedule',fields,'Approve and queue email',{
  kind:'service',subjectId:rule.id,version:rule.version,assetVersion:asset.version,jobId:job.id,returnTo:'service',to,consentWordingVersion:SERVICE_WORDING_VERSION
 })}</details>`+completion
}

export function serviceReminderStops(state:State,job:Row,asset:Row) {
 const refs={assetId:asset.id,version:asset.version,jobId:job.id}
 const sale=soldAsset(asset)?'<p>Vehicle sold or returned.</p>':form('coverage.transfer',field('Sale or return evidence','reason','text','','required'),'Record vehicle sold or returned',{...refs,returnTo:'service'})
 const optOut=serviceOptedOut(state,asset)?'<p>Customer opted out of service reminders.</p>':serviceRecipient(asset)?form('serviceInterval.optOut',field('How the customer opted out','evidence','text','','required'),'Record service reminder opt-out',refs):''
 return `<details><summary>Stop vehicle reminders</summary>${sale}${optOut}</details>`
}
