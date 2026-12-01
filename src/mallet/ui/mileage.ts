import {assetType,requiresReturnReading} from '../asset-types'
import {readings,serviceDue} from '../mileage'
import {e,field,select,form,box,rows,when} from './common'
import {human,type Actor} from '../auth'
import {serviceReminderActions,serviceReminderStops} from './service-reminders'
export function mileagePanel(state:any,job:any,actor:Actor,localApprovals:ReadonlySet<string>) {
 if(!requiresReturnReading(job.asset))return ''
 const all=rows(state,'reading').filter(r=>r.jobId===job.id).sort((a,b)=>a.observedAt.localeCompare(b.observedAt)||a.at.localeCompare(b.at)||a.id.localeCompare(b.id)),active=readings(state,job.assetId),ids=new Set(active.map(r=>r.id))
 const ledger=all.length?`<ul class="list">${all.map(r=>`<li class="plain"><strong>${e(r.value.toLocaleString('en-US'))} ${e(r.unit)} · ${e(r.stage)}</strong><p>Observed ${when(r.observedAt)} · ${e(r.by.name)}${ids.has(r.id)?'':' · Superseded'}${r.regression?' · Warning: reading regresses against another observation':''}</p>${r.corrects?`<p>Correction of ${e(all.find(x=>x.id===r.corrects)?.value)}: ${e(r.reason)}</p>`:''}</li>`).join('')}</ul>`:'<p>No observed mileage or hours for this visit.</p>'
 const asset=rows(state,'asset').find(a=>a.id===job.assetId)
 const due=serviceDue(state,job.assetId,new Date().toISOString()).map(r=>{
  const threshold=r.dueValue==null?'':`${e(r.dueValue.toLocaleString('en-US'))} ${e(r.unit)}`
  const reading=threshold?(r.distanceDue===null?'No observed reading in this unit.':r.distanceDue?'Reading threshold reached.':'Reading threshold not reached.'):''
  return `<li class="plain" id="service-reminder-${e(r.id)}"><strong>${e(r.name)}</strong>
   <p>Due at ${[threshold,e(r.dueDate)].filter(Boolean).join(' or ')}. ${r.timeDue?'Time due.':''} ${reading} ${r.latest?`Last observed: ${e(r.latest.value.toLocaleString('en-US'))} ${e(r.unit)} on ${when(r.latest.observedAt)}.`:''}</p>
   ${asset&&human(actor)?serviceReminderActions(state,job,r,asset,actor.role==='owner',localApprovals):''}</li>`
 }).join('')
 const units=()=>select('Units','unit',[['miles','Miles'],['km','Kilometers'],['hours','Hours']],assetType(job.asset)==='equipment'?'hours':'miles')
 const inputs=human(actor)?`<details><summary>Record mileage or hours</summary>${form('reading.record',`<div class="fields">${field('Observed reading','value','number','','required min="0" step="1"')}${units()}${select('Reading stage','stage',[['intake','Intake'],['out','Out']])}${field('Observed at (with timezone)','observedAt','text','','required placeholder="2026-10-19T09:00:00-04:00"')}</div>${select('Correct prior reading (optional)','corrects',[['','New observation'],...all.filter(r=>ids.has(r.id)).map(r=>[r.id,`${r.value} ${r.unit} · ${r.stage}`] as [string,string])])}${field('Correction reason (required for correction)','reason')}`,'Save reading',{jobId:job.id,version:job.version})}</details><details><summary>Add service due trigger</summary>${form('serviceInterval.save',`${field('Service name','name','text','','required')}<div class="fields">${field('Due reading','dueValue','number','','min="0" step="1"')}${units()}${field('Due date (UTC)','dueDate','date')}</div><p>Enter either threshold or both. Mallet uses observed readings and the UTC calendar date.</p>`,'Save service trigger',{jobId:job.id,version:job.version})}</details>`:''
 return box('Mileage & service due',ledger+(due?`<ul class="list">${due}</ul>`:'')+inputs+(due&&asset&&actor.role==='owner'?serviceReminderStops(state,job,asset):''),{id:'mileage-service'})
}
