import {STATUS_WORDING,STATUS_WORDING_VERSION,noticeFooter,noticeKinds,noticeLabels,noticeSource,noticeSubject,statusEmailWithdrawn,statusTemplate} from '../status-notices'
import {repairMessages} from '../read-model/repair-messages'
import {box,e,field,select,area,form,rows,when} from './common'
import type {Row,State} from '../model'

export function statusNoticePage(s:State,job:Row,query:string){
 const asset=rows(s,'asset').find(a=>a.id===job.assetId)
 const consents=rows(s,'statusConsent').filter(c=>c.jobId===job.id)
 const notices=rows(s,'statusNotice').filter(n=>n.jobId===job.id)
 const recipient=asset?.customerEmail?.trim().toLowerCase()??''
 const consent=consents.filter(c=>c.localAuthority&&!c.withdrawnAt&&c.to===recipient).sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id)).at(-1)
 const withdrawn=statusEmailWithdrawn(s,job.assetId,recipient)
 const consentForm=!asset?.privacyErasedAt&&!withdrawn?form('statusNotice.consent',field('Customer email','to','email',asset?.customerEmail,'required')+`<p>${e(STATUS_WORDING)}</p>`+field('Customer permission time with UTC offset','consentedAt','text','','required')+select('Permission capture channel','captureChannel',[['in-person','In person'],['telephone','Telephone'],['customer-email','Customer email'],['customer-form','Customer form']])+area('Permission evidence reference','sourceEvidence','','required')+'<label class="check"><input type="checkbox" name="consent" value="yes" required> The customer affirmatively chose email for these repair updates.</label>','Record email permission',{jobId:job.id,version:job.version,wordingVersion:STATUS_WORDING_VERSION,channel:'email'}):'<p>Status email is unavailable after withdrawal or erasure.</p>'
 const permission=consents.map(c=>`<li class="plain"><strong>${e(c.to)}</strong>${!c.localAuthority?'<p>History only · fresh local permission required</p>':''}<p>${e(c.wordingVersion)} · ${e(c.captureChannel)} · ${when(c.consentedAt)}</p><details><summary>Permission evidence</summary><p>${e(c.wording)}</p><p>${e(c.sourceEvidence)} · recorded by ${e(c.by.name)} at ${when(c.at)}</p></details>${c.withdrawnAt?`<p>Customer opted out · ${e(c.withdrawal.reason)} · ${e(c.withdrawal.by.name)} ${when(c.withdrawnAt)}</p>`:form('statusNotice.withdraw',area('Customer withdrawal evidence','reason','','required'),'Withdraw email permission',{jobId:job.id,consentId:c.id,version:c.version})}</li>`).join('')
 const approval=consent&&!withdrawn?noticeKinds.map(kind=>{
  let source:Row
  try{source=noticeSource(s,job.id,kind).source}catch{return ''}
  if(notices.some(n=>n.sourceId===source.id&&n.kind===kind))return ''
  const template=statusTemplate(s,kind),pickup=['ready','pickup'].includes(kind)
  const fields=`<p>Template ${e(template.templateVersion)} · current stage recorded ${when(source.at)}</p><p>To ${e(consent.to)}<br>Subject: ${e(noticeSubject(kind))}</p><p>${e(noticeLabels[kind])}</p>`
   +area('Customer-safe message','customerText',template.wording,'aria-label="Customer-safe message" required maxlength="2000"')
   +`<p>${e(noticeFooter)}</p>`
   +select('Delivery','sendMode',[['scheduled','Schedule email'],['now','Send now']])
   +field('Send time with UTC offset','dueAt','text','','placeholder="Required for scheduled email"')
   +field('Approval expiry with UTC offset','expiresAt','text','','required')
   +field('Recipient timezone','timeZone','text','America/New_York','required')
   +field('First allowed hour','allowedStart','number',9,'required min="0" max="23"')
   +field('Last allowed hour (exclusive)','allowedEnd','number',18,'required min="0" max="23"')
   +(pickup?field('Pickup follow-up deadline with UTC offset','pickupDueAt','text','','required')+area('Shop pickup follow-up policy','pickupPolicy','','required'):'')
   +'<label class="check"><input type="checkbox" name="confirm" value="yes" required> I reviewed the exact customer-safe message, recipient, template and stage. Approve one email.</label>'
  return box(noticeLabels[kind],form('statusNotice.approve',fields,'Approve one email',{jobId:job.id,jobVersion:job.version,sourceId:source.id,kind,templateVersion:template.templateVersion,consentId:consent.id,version:consent.version}))
 }).join(''):''
 const templates=noticeKinds.map(kind=>{
  const template=statusTemplate(s,kind)
  return `<details><summary>${e(noticeLabels[kind])} · ${e(template.templateVersion)}</summary>${form('statusNotice.saveTemplate',area('Template wording','wording',template.wording,'required maxlength="2000"'),'Save new version',{jobId:job.id,kind,templateVersion:template.templateVersion})}</details>`
 }).join('')
 const path='/app/jobs/'+encodeURIComponent(job.id)+'/notifications'
 const search=`<form method="get" action="${e(path)}#message-history">${field('Search message history','q','search',query,'maxlength="200"')}<button>Search</button></form>`
 const exportUrl=path+'/history.json'+(query?'?'+new URLSearchParams({q:query}):'')
 const localConsentIds=new Set(consents.filter(c=>c.localAuthority).map(c=>c.id))
 const historicalOutreachIds=new Set(rows(s,'outreach').filter(r=>r.localAuthority===false).map(r=>r.id))
 const outcomes=repairMessages(s,job.id,query).map(n=>messageItem(n,n.purpose==='repair-status'?!localConsentIds.has(n.permission?.id):historicalOutreachIds.has(n.id))).join('')
 const history=search+`<p><a href="${e(exportUrl)}">Export message history (JSON)</a></p>`+(outcomes?'<ul class="list">'+outcomes+'</ul>':query?'<p>No matching messages for this repair.</p>':'<p>No approved messages for this repair.</p>')
 return `<div class="narrow"><p><a href="/app/jobs/${e(job.id)}">Back to repair</a></p>${box('Status email permission',(permission?'<ul class="list">'+permission+'</ul>':'')+'<details><summary>Record customer permission</summary>'+consentForm+'</details>')}${approval}${box('Message history',history,{id:'message-history'})}${box('Shop email templates',templates)}</div>`
}

function messageItem(n:ReturnType<typeof repairMessages>[number],historical:boolean){
 const status=n.purpose==='repair-status'
 const resolution=n.resolution?`<p>Resolved: ${e(n.resolution.reason??n.resolution.evidence)} · ${e(n.resolution.by.name)} · ${when(n.resolution.at)}</p>`:''
 const action={jobId:n.jobId,id:n.id,version:n.version}
 const controls=(status&&n.status==='pending'&&!historical?form('statusNotice.stop',area('Stop reason','reason','','required'),'Stop email',action):'')
  +(status&&!n.resolution&&(['failed','uncertain'].includes(n.status)||n.uncollectedTaskId)?form('statusNotice.resolve',area('Staff resolution','reason','','required'),'Record contact resolution',action):'')
 const detail=`<p>${e(n.subject)}</p><p>${e(n.content).replaceAll('\n','<br>')}</p>
  <p>${e(n.policy.timeZone)} · allowed ${n.policy.allowedStart}:00–${n.policy.allowedEnd}:00 · expires ${when(n.policy.expiresAt)}</p>
  <p>Approved by ${e(n.approvedBy.name)} at ${when(n.approvedAt)} · source ${e(n.sourceId)}</p>
  ${n.policy.reference?`<p>Policy ${e(n.policy.reference)}</p>`:''}
  ${n.permission?`<p>Permission ${e(n.permission.wordingVersion)} · ${e(n.permission.evidence)}</p>`:''}
  ${n.withdrawal?`<p>Customer opted out · ${e(n.withdrawal.reason)} · ${when(n.withdrawal.at)}</p>`:''}
  ${n.claimedAt?`<p>Claimed ${when(n.claimedAt)}</p>`:''}
  ${n.outcomeAt?`<p>Outcome ${when(n.outcomeAt)} · ${e(n.provider)} · ${e(n.providerReference)}</p>`:''}
  ${n.policy.pickupDueAt?`<p>Pickup deadline ${when(n.policy.pickupDueAt)} · ${e(n.policy.pickupPolicy)}</p>`:''}`
 return `<li class="plain"><strong>${e(n.label)} · ${e(n.status)}</strong><p>${e(n.to)} · ${e(n.templateVersion??'')} · ${n.sendMode==='now'?'Send now':'Scheduled'} ${when(n.dueAt)}</p>
  ${n.status==='accepted'?'<p>Handed to the mail provider; delivery is not confirmed.</p>':n.status==='pending'&&historical?'<p>Historical approval. No email will be sent.</p>':n.status==='claimed'?historical?'<p>Historical send claim. No provider outcome was recorded.</p>':'<p>Waiting for the provider outcome.</p>':['failed','uncertain'].includes(n.status)?'<p>Staff contact required. No automatic retry.</p>':''}
  ${n.stopReason||n.outcomeReason?`<p>${e(n.stopReason??n.outcomeReason)}</p>`:''}
  ${n.uncollectedTaskId?`<p>Uncollected repair: owner follow-up ${n.pickupClosed?'resolved':'required'}</p>`:''}
  <details><summary>Exact approved message and outcome</summary>${detail}</details>${controls}${resolution}</li>`
}
