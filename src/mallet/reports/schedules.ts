import {createHash} from 'node:crypto'
import {operatorMail} from '../../mail.server.mjs'
import type {Bindings} from '../../auth.server'
import {runtimeBindings} from '../../auth.server'
import type {Actor,Authority} from '../auth'
import {execute,fail,load,rows} from '../model'
import {DEFAULT_SHOP_ZONE,shopTimeZone} from '../promise-zone'
import {technicianReport,period} from './technicians'
import {turnaroundReport} from './turnaround'
import {technicianCsv,turnaroundCsv,weeklyShopCsv} from './csv'
import {currentShopWeek,shiftShopDay,shopWeek} from './shop-week'
import {weeklyShopReport} from './weekly'
import {weeklyShopEmail} from '../ui/weekly-report'

const scheduler={id:'report-scheduler',name:'Report scheduler',role:'system'} as const
const validGrant=`FROM mallet_report_schedules r JOIN oa_operators o ON o.id=r.owner_id JOIN mallet_records f ON f.kind='reportFilter' AND f.id=r.filter_id
 WHERE o.status='active' AND o.role='owner' AND o.version=r.owner_version AND o.email=r.email AND json_extract(f.value,'$.archived')=0
 AND json_extract(f.value,'$.ownerId')=r.owner_id AND json_extract(f.value,'$.schedule.active')=1 AND json_extract(f.value,'$.schedule.at')=r.consent_at`
const currentZone=`COALESCE((SELECT json_extract(value,'$.timeZone') FROM mallet_records WHERE kind='promiseSettings'), '${DEFAULT_SHOP_ZONE}')`
const currentZoneVersion="COALESCE((SELECT revision FROM mallet_records WHERE kind='promiseSettings'), 0)"
const matchingZone=`(json_extract(f.value,'$.report')<>'weekly' OR (json_extract(f.value,'$.schedule.timeZone')=${currentZone} AND json_extract(f.value,'$.schedule.timeZoneVersion')=${currentZoneVersion}))`

export async function configureReportSchedule(env:Bindings,actor:Actor,authority:Authority,input:any){
 if(actor.role!=='owner')fail('FORBIDDEN','Only the current owner may schedule a report to their own native email.',null,403)
 const person=await env.DB.prepare("SELECT email,version FROM oa_operators WHERE id=? AND role='owner' AND status='active'").bind(actor.id).first<{email:string,version:number}>()
 if(!person)fail('FORBIDDEN','An active owner is required.',null,403)
 const result=await execute(env.DB,actor,'reportFilter.schedule',{...input,to:person.email},authority)
 // Recording consent first is safe if activation fails: no mail can run without the local grant.
 const current='EXISTS(SELECT 1 FROM mallet_records WHERE kind=\'reportFilter\' AND id=? AND revision=?)'
 if(result.schedule.active)await env.DB.prepare(`INSERT INTO mallet_report_schedules(filter_id,owner_id,owner_version,email,due_at,every_days,consent_at) SELECT ?,?,?,?,?,?,? WHERE (${authority.sql}) AND ${current} ON CONFLICT(filter_id) DO UPDATE SET owner_id=excluded.owner_id,owner_version=excluded.owner_version,email=excluded.email,due_at=excluded.due_at,every_days=excluded.every_days,consent_at=excluded.consent_at`).bind(result.id,actor.id,person.version,person.email,result.schedule.nextAt,result.schedule.everyDays,result.schedule.at,...authority.params,result.id,result.version).run()
 else await env.DB.prepare(`DELETE FROM mallet_report_schedules WHERE filter_id=? AND owner_id=? AND ${current}`).bind(result.id,actor.id,result.id,result.version).run()
 return result
}
/** One durable claim per occurrence; an uncertain or failed handoff disables future authority. */
export async function runReportSchedules(env:Bindings,scheduledTime:number){
 const now=new Date(scheduledTime).toISOString(),mail=operatorMail(env);if(!mail)return
 const due=(await env.DB.prepare(`SELECT r.* ${validGrant} AND ${matchingZone} AND r.due_at<=? ORDER BY r.due_at LIMIT 20`).bind(now).all<{filter_id:string,owner_id:string,email:string,due_at:string,every_days:number,consent_at:string}>()).results
 for(const schedule of due){
  const s=await load(env.DB),filter=rows(s,'reportFilter').find(r=>r.id===schedule.filter_id)
  if(!filter||filter.archived||filter.ownerId!==schedule.owner_id)continue
  const grant=`${validGrant} AND r.filter_id=? AND r.consent_at=? AND ${matchingZone}`
  const grantParams=[schedule.filter_id,schedule.consent_at]
  const sql=`EXISTS(SELECT 1 ${grant} AND r.due_at=?)`,params=[...grantParams,schedule.due_at]
  const disable=()=>env.DB.prepare('DELETE FROM mallet_report_schedules WHERE filter_id=? AND consent_at=?').bind(...grantParams).run()
  const advance=(nextAt:string)=>env.DB.prepare('UPDATE mallet_report_schedules SET due_at=? WHERE filter_id=? AND consent_at=? AND due_at=?').bind(nextAt,...grantParams,schedule.due_at).run()
  const actor={id:schedule.owner_id,name:filter.by.name,role:'owner'} as const
  const weekly=filter.report==='weekly'
  // The cron timestamp selects due work. Weekly receipts use when the Worker actually runs.
  const receiptTime=weekly?undefined:now
  let content:string|undefined,message:{subject:string,html:string,text:string},weekFrom:string|undefined,nextAt:string
  if(weekly){
   const timeZone=filter.schedule.timeZone
   if(timeZone!==shopTimeZone(s))continue
   const nextWeek=currentShopWeek(schedule.due_at,timeZone)
   weekFrom=shiftShopDay(nextWeek,-7)
   nextAt=new Date(shopWeek(nextWeek,timeZone).endMs).toISOString()
   const receipt=rows(s,'reportDelivery').find(d=>d.weekFrom===weekFrom)
   if(receipt){
    // Keep the due week fixed during handoff. An unknown outcome blocks further mail after a restart.
    if(receipt.status==='unconfirmed')continue
    if(receipt.filterId===filter.id&&receipt.consentAt===schedule.consent_at&&!['accepted','development'].includes(receipt.status))await disable()
    else await advance(nextAt)
    continue
   }
   const origin=runtimeBindings(env).AUTH_ORIGIN
   const people=(await env.DB.prepare("SELECT id,display_name AS name FROM oa_operators WHERE status IN ('active','invited')").all<{id:string,name:string}>()).results
   const report=weeklyShopReport(s,actor,shopWeek(weekFrom,timeZone),new Date().toISOString(),Object.fromEntries(people.map(person=>[person.id,person.name])))
   const attachCsv=env.MAIL_PROVIDER!=='rer'
   if(attachCsv)content=weeklyShopCsv(report,origin)
   message=weeklyShopEmail(report,origin,attachCsv)
  }else{
   const p=period(filter.from,filter.to,now)
   content=filter.report==='technicians'?technicianCsv(technicianReport(s,actor,p,now)):turnaroundCsv(turnaroundReport(s,p,now))
   message={subject:'Scheduled report: '+filter.name,html:'<p>Your consented native report is attached. Handed to the mail provider does not mean delivered.</p>',text:'Your consented native report for '+filter.from+' through '+filter.to+'. CSV attached. Mail provider handoff does not confirm delivery.'}
   nextAt=new Date(scheduledTime+schedule.every_days*86400000).toISOString()
  }
  let claim:any
  try{claim=await execute(env.DB,scheduler,'reportDelivery.claim',{filterId:filter.id,dueAt:schedule.due_at,weekFrom,to:schedule.email,contentHash:createHash('sha256').update(content??message.text).digest('hex'),consentAt:schedule.consent_at},{sql,params},receiptTime)}catch{continue}
  if(!weekly)await advance(nextAt)
  const allowed=await env.DB.prepare(`SELECT 1 AS ok ${grant}`).bind(...grantParams).first()
  let outcome:any={status:'failed',provider:'permission-revoked'}
  const filename=weekly?`mallet-weekly-${weekFrom}.csv`:`mallet-${filter.report}.csv`
  const attachments=content===undefined?{}:{attachments:[{filename,contentType:'text/csv',content:new TextEncoder().encode(content)}]}
  if(allowed)try{outcome=await mail.send({deliveryId:claim.id,from:String(env.MAIL_FROM??''),to:[schedule.email],...message,...attachments,headers:{}})}catch{outcome={status:'uncertain',provider:'mail'}}
  const status=['accepted','development'].includes(outcome.status)?outcome.status:outcome.status==='uncertain'?'uncertain':'failed'
  await execute(env.DB,scheduler,'reportDelivery.outcome',{deliveryId:claim.id,status,provider:outcome.provider??'mail'},undefined,receiptTime)
  if(!['accepted','development'].includes(status))await disable()
  else if(weekly)await advance(nextAt)
 }
}

export async function reportFilterView(env:Bindings,actor:Actor,filters:any[]){
 const active=(await env.DB.prepare(`SELECT r.filter_id,r.due_at ${validGrant} AND r.owner_id=? AND ${matchingZone}`).bind(actor.id).all<{filter_id:string,due_at:string}>()).results
 const s=await load(env.DB)
 return filters.map(f=>{const grant=active.find(r=>r.filter_id===f.id);return {...f,localScheduleActive:!!grant,nextDueAt:grant?.due_at,deliveries:rows(s,'reportDelivery').filter(d=>d.filterId===f.id&&d.ownerId===actor.id).sort((a,b)=>b.at.localeCompare(a.at)||b.dueAt.localeCompare(a.dueAt)).map(d=>({dueAt:d.dueAt,at:d.at,outcomeAt:d.outcomeAt,status:d.status,weekFrom:d.weekFrom}))}})
}
