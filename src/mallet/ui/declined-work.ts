import {outreachPanel} from './outreach'
import {e,box,field,area,select,form,rows,money,when} from './common'
import {readings} from '../mileage'
import {declinedMileageObservation} from '../declined-work-review'
import {human,type Actor} from '../auth'
import {jobEstimates} from '../supplement-scope'
import {estimateLabel} from './repair-lines'
export function declinedPanel(state:any,job:any,actor:Actor,people:any[]=[]) {
 const all=rows(state,'declinedWork').filter(r=>r.assetId===job.assetId)
 const observed=readings(state,job.assetId).filter(r=>r.jobId===job.id)

 const register=all.map(r=>{
  const latest=declinedMileageObservation(state,r),due=(r.dueValue!==null&&latest&&latest.value>=r.dueValue)||(r.dueDate&&new Date().toISOString().slice(0,10)>=r.dueDate)
  const proposals=r.proposals.map((p:any)=>{const q=rows(state,'estimate').find(q=>q.id===p.estimateId),accepted=q?.authorisation?.lineIds.includes(p.lineId);return `<li>Repriced ${when(p.at)} · <a href="/app/jobs/${e(p.jobId)}">${accepted?'Fresh customer authorization recorded':q?.authorisation?'Declined again':'Awaiting fresh customer decision'}</a> · ${e(p.reason)}</li>`}).join('')
  const reprice=human(actor)&&r.jobId!==job.id&&!job.estimateId&&!['completed','invoiced'].includes(job.status)?form('decline.reprice',`${field('New unit price (USD before tax)','unitCents','number','','required min="0" step="0.01"')}${field('New quantity','quantity','number',r.line.quantity,'required min="0.001" step="0.001"')}${area('Why this work is still needed','reason','','required')}`,'Prepare repriced estimate',{declinedWorkId:r.id,itemVersion:r.version,jobId:job.id,version:job.version}):''
  return `<li class="plain"><strong>${e(r.line.description)} · ${e(r.disposition)}</strong><p>${due?'Follow-up due':'Follow-up not due from recorded observations'}</p><p>Original revision ${e(r.revision)}: ${money(r.line.totalCents)} including tax, ${e(r.line.quantity)} × ${money(r.line.unitCents-(r.line.unitDiscountCents??0))} before tax. Declined work is not sold.</p><p>${when(r.at)} · Owner: ${e(r.owner.name)} · Observed ${e(r.reading.value.toLocaleString('en-US'))} ${e(r.unit)} on ${when(r.reading.observedAt)}</p><p>Reason: ${e(r.reason)}<br>Evidence: ${e(r.evidence)}</p><p><a href="/app/jobs/${e(r.jobId)}/media">Inspection evidence from original visit</a></p><p>Follow up ${r.dueValue!==null?`at ${e(r.dueValue.toLocaleString('en-US'))} ${e(r.unit)}`:''}${r.dueDate?` ${r.dueValue!==null?'or ':''}on ${e(r.dueDate)} (UTC)`:''}.</p>${proposals?`<ul>${proposals}</ul>`:''}${reprice}${actor.role==='owner'?outreachPanel({...state,nativeOutreachStaff:people},'declined',r,{returnTo:'declined',jobId:job.id}):''}</li>`
 }).join('')
 const decisions=jobEstimates(state,job).map(quote=>{const rev=quote.revisions.at(-1),auth=quote.authorisation;return {quote,rev,declined:auth?rev.lines.filter((l:any)=>!auth.lineIds.includes(l.id)&&!all.some(r=>r.estimateId===quote.id&&r.revision===rev.n&&r.line.id===l.id)):[]}}).filter(x=>x.declined.length)
 const declinedHere=decisions.map(({quote,rev,declined})=>
  `<p>Declined on <a href="#estimate-${e(quote.id)}">${e(estimateLabel(quote,rev.n))}</a> · ${declined.map((line:any)=>e(line.description)).join(', ')}</p>`
 ).join('')
 const capture=human(actor)&&decisions.length?(observed.length?decisions.map(({quote,rev,declined})=>`<details><summary>Keep a declined or deferred item${quote.supplementOf?` · supplement ${e(quote.sequence)}`:''}</summary>${form('decline.record',`${select('Declined estimate item','lineId',declined.map((l:any)=>[l.id,l.description]))}${select('Disposition','disposition',[['declined','Declined'],['deferred','Deferred']])}${select('Observed mileage or hours','readingId',observed.map(r=>[r.id,`${r.value} ${r.unit} · ${r.stage}`]))}${area('Reason for declining or deferring','reason','','required')}${area('Customer evidence / reference','evidence','','required')}<div class="fields">${field('Follow up at reading (same units)','dueValue','number','','min="0" step="1"')}${field('Follow up date (UTC)','dueDate','date')}</div><p>Enter a reading or a date. Either trigger becoming due is enough; no message is sent.</p>`,'Save declined work',{estimateId:quote.id,version:quote.version})}</details>`).join(''):'<p>Record observed mileage or hours on this visit before saving a follow-up.</p>'):''
 return all.length||declinedHere?box('Declined work',`${declinedHere}${declinedHere?'<p>These decisions are on the repair. Saving a follow-up is a separate step.</p>':''}${human(actor)&&!actor.staff?`<p><a href="/app/jobs/${e(job.id)}/declined-review">Review declined work with current sources</a></p>`:''}${register?`<ul class="list">${register}</ul>`:'<p>No follow-ups saved for this vehicle.</p>'}${capture}`):''
}
