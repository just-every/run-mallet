import {assetType,assetTypeName} from '../asset-types'
import {assetFormFields,assetDetails,assetEdit,assetTypePicker} from './asset-types'
import {e,field,select,form,box,rows,badge,status,join,when,person,initials,role,type Names} from './common'
import {repair} from './repair'
import {human,type Actor} from '../auth'
import {edition,profile} from '../profile'
import {assetRegister} from '../workshop'


const {copy, category, registerHome, defaultBookingMinutes} = edition

// A dense table that becomes stacked rows on phones; each cell carries its column name for that layout.
const table=(head:string[],body:string[][],extra='')=>`<div class="table${extra?` ${extra}`:''}"><table><thead><tr>${head.map(h=>`<th>${e(h)}</th>`).join('')}</tr></thead><tbody>${body.map(cells=>`<tr>${cells.map((c,i)=>`<td data-label="${e(head[i])}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
const empty=(text:string,action='')=>`<div class="empty"><img src="/brand/mark.svg" alt="" width="56" height="56"><p>${text}</p>${action}</div>`

// Every repair order: open ones by start time first, then invoiced visits, most recent first.
export function repairOrders(state:any,names:Names) {
 const jobs=rows(state,'job'),open=(j:any)=>j.status!=='invoiced'
 const ordered=[...jobs].sort((a,b)=>open(a)!==open(b)?(open(a)?-1:1):open(a)?a.startAt.localeCompare(b.startAt):b.startAt.localeCompare(a.startAt))
 if(registerHome){
  if(!ordered.length) return box(copy.bookings,empty(e(copy.historyEmpty)))
  return `<section class="card flush">${table([copy.booking,copy.record,copy.resource,copy.assignee,'Booked for'],ordered.map(j=>[
   `<a class="strong" href="/app/jobs/${e(j.id)}">${e(j.title)}</a>`,e(j.asset?.label),e(j.bayId),e(person(names,j.technicianId)),when(j.startAt,j.endAt)
  ]),'orders')}</section>`
 }
 if(!jobs.length)return box('Repair orders',empty('No repair orders yet. Add a customer’s vehicle, then book its first visit.','<a class="button primary" href="/app/customers#add">New repair order</a>'))
 return `<section class="card flush">${table(['Repair','Vehicle','Customer','Bay','Technician','Booked for','Status'],ordered.map(j=>{const r=repair(state,j),tech=person(names,j.technicianId);return [`<a class="strong" href="/app/jobs/${e(j.id)}">${e(j.title)}</a>`,e(r.asset?.label),e(r.asset?.customerName),e(j.bayId),`<span class="tech"><span class="avatar" aria-hidden="true">${e(initials(tech))}</span>${e(tech)}</span>`,when(j.startAt,undefined,'short'),r.column?badge(r.chip[0],r.chip[1]):status(j.status)]}),'orders')}</section>`
}

// The customer register: every vehicle with its owner and visits, and the form that starts a repair order.
export function customers(state:any,actor:Actor,selected='vehicle',query='') {
 const type=['vehicle','bicycle','equipment','device'].includes(selected)?selected:'vehicle'
 const registerCategory=category??profile.equipmentCategory
 const q=registerCategory||registerHome?query.trim().slice(0,200):''
 const assets=assetRegister(state,q)
 const exportLink=profile.equipmentCategory&&human(actor)&&!actor.staff
  ? `<p class="card-foot"><a href="/api/mallet/assets/register.csv?${e(new URLSearchParams({q}).toString())}">Download asset register CSV</a></p>`
  : ''
 const searchForm=registerCategory||registerHome?`<form method="get" action="/app/customers"><input type="hidden" name="type" value="${e(type)}">${field('Search '+copy.register.toLowerCase(),'q','search',q,'maxlength="200"')}<button>Search</button></form>${exportLink}`:''
 const columns=[copy.customer,copy.record,copy.identifier,...(registerCategory?[registerCategory.label]:[]),copy.bookings]
 const assetRows=assets.map(a=>[
  `<span class="strong">${e(a.customerName)}</span><small>${e(a.customerEmail)}</small>`,
  `<a class="strong" href="/app/assets/${e(a.id)}">${e(a.label)}</a>${registerHome?'':`<small>${e(assetTypeName(a))}</small>`}`,
  `<span class="mono">${e(a.identifier)}</span>`,...(registerCategory?[e(a.category||'Not specified')]:[]),`${a.visits?.length??0}`
 ])
 const list=assets.length?`<section class="card flush">${table(columns,assetRows,'register')}</section>`:box(copy.register,empty(e(q?'No matching records.':copy.registerEmpty)))
 const action=registerHome?copy.addRecord:type==='vehicle'?'Add vehicle':'Add asset'
 const add=human(actor)?box(copy.addRecord,`<p class="muted">${e(copy.addRecordIntro)}</p>${registerHome?'':assetTypePicker(type)}${!registerHome&&type==='vehicle'?'<p><a href="/app/check-ins/vehicle">Register a vehicle by VIN</a></p>':''}${form('asset.create',assetFormFields({},registerHome?'vehicle':type),action)}`,{id:'add'}):''
 return `${human(actor)&&!registerHome?`<p><a href="/app/repair-history">Imported repair history</a>${actor.role==='owner'?' · <a href="/app/accounts">Customer and fleet accounts</a>':''}</p>`:''}<div class="grid wide-left"><div class="col">${searchForm}${list}</div><div class="col">${add}</div></div>`
}

// Exact-revision decisions a person made on prepared work.
export function approvals(state:any) {
 const jobs=rows(state,'job'),list=rows(state,'approval').sort((a,b)=>b.at.localeCompare(a.at))
 const label=(a:any)=>{const subject=rows(state,a.subjectKind).find(x=>x.id===a.subjectId),job=jobs.find(j=>j.id===subject?.jobId);return [a.subjectKind==='proposal'?'Dispatch plan':a.subjectKind==='invoice'?'Invoice':'Estimate',job]}
 if(!list.length)return box('Approval record',empty('Exact-revision decisions appear here when a person approves prepared work.'))
 return `<section class="card flush">${table(['Decision','Repair order','Revision','Prepared by','Approved by','When'],list.map(a=>{const [kind,job]=label(a);return [`<span class="strong">${e(kind)}</span>`,job?`<a href="/app/jobs/${e(job.id)}">${e(job.title)}</a><small>${e(job.asset?.label)}</small>`:'Repair job',e(a.revision),`${e(a.preparedBy.name)}<small>${e(role(a.preparedBy.role))}</small>`,e(a.approvedBy.name),when(a.at,undefined,'short')]}),'decisions')}</section>`
}

// operators: the active people a visit can be assigned to; prefill: the booking-form values to restore after a refused booking.
export function assetPage(state:any,id:string,actor:Actor,names:Names,operators:{id:string,name:string,role:string,status:string}[],prefill:Record<string,string>={},importedHistory=false) {
 const a=rows(state,'asset').find(x=>x.id===id);if(!a)return null
 const jobs=rows(state,'job').filter(j=>j.assetId===id)
 const visits=jobs.length?`<ul class="list">${jobs.map(j=>{const r=repair(state,j);return `<li><a class="row" href="/app/jobs/${e(j.id)}"><span class="row-title"><span class="row-name">${e(j.title)}</span>${r.column&&!registerHome?badge(r.chip[0],r.chip[1]):status(j.status)}</span><span class="row-meta">${when(j.startAt,registerHome?j.endAt:undefined)} · ${join(j.bayId,person(names,j.technicianId))}</span></a></li>`}).join('')}</ul>`:`<p class="muted">${e(importedHistory?'No visits booked in Mallet.':copy.historyEmpty)}</p>`
 const eraseLabel=registerHome?'Erase unused '+copy.record.toLowerCase():assetType(a)==='vehicle'?'Erase unused vehicle':'Erase unused asset'
 const eraseNote=registerHome?'This erases the unused record. Download a fresh backup afterward.':'This removes this unused asset and its imported personal data. Backups made before erasing still hold it and are refused on restore, so download a fresh backup afterwards. Assets with visits retain their service and financial records.'
 const erase=actor.role==='owner' && !jobs.length && !importedHistory?box(eraseLabel,`<p>${eraseNote}</p>${form('asset.erase',field('Type ERASE to confirm','confirm','text','','required'),eraseLabel,{assetId:a.id},'danger')}`):''
 const booking=profile.visitBooking
 const chosen=prefill.technicianId??(booking?'':actor.id)
 const people:[string,string][]=operators.filter(o=>!booking||o.status==='active').map(o=>[o.id,`${o.name} (${role(o.role)}${o.status==='invited'?', invited':''})`])
 if(booking)people.unshift(['',`Choose ${booking.assigneeLabel.toLowerCase()}`])
 else if(chosen&&!operators.some(o=>o.id===chosen))people.unshift([chosen,person(names,chosen)])
 const resource=booking
  ?select(booking.resourceLabel,'bayId',[['',`Choose ${booking.resourceLabel.toLowerCase()}`],...booking.resources.map(name=>[name,name] as [string,string])],prefill.bayId,true)
  :field(!registerHome&&assetType(a)==='vehicle'?'Bay':copy.resource,'bayId','text',prefill.bayId??copy.resourceDefault,'required')
 const example=booking?.timeExample??'2026-10-19T09:00:00-04:00'
 const hint=booking?`Choose a ${e(booking.resourceLabel.toLowerCase())} and an assignee from your team. Use ISO times with a UTC offset, such as ${e(example)}. Overlapping assignments are refused.`
  :registerHome?'Use ISO timestamps with a UTC offset. Overlapping resources or assignments are refused.'
  :'Technicians are the shop’s people, including those invited who have not yet signed in. Use ISO times with a UTC offset, for example 2026-10-19T09:00:00-04:00 (Eastern daylight time, March to November) or -05:00 (Eastern standard time). Times are shown in this browser’s timezone, with its name. Overlapping bays or technicians are refused.'
 const durationHint=defaultBookingMinutes?` Leave the end blank for a ${defaultBookingMinutes}-minute booking.`:''
 const book=human(actor)?box(copy.bookHeading,form('job.book',field(booking?.requestLabel??copy.bookingTitle,'title','text',prefill.title,'required')+`<div class="fields">${resource}${select(booking?.assigneeLabel??copy.assignee,'technicianId',people,chosen,Boolean(booking))}${field('Start (with timezone)','startAt','text',prefill.startAt,`required placeholder="${e(example)}"`)}${field(defaultBookingMinutes?'End (optional, with timezone)':'End (with timezone)','endAt','text',prefill.endAt,defaultBookingMinutes?'':'required')}</div><p class="muted">${hint}${durationHint}</p>`,copy.book,{assetId:a.id,version:a.version}),{id:'book'}):''
 return {title:a.label,subtitle:join(a.customerName,a.identifier,a.customerEmail),body:`<div class="grid"><div class="col">${assetDetails(a)}${human(actor)?assetEdit(a):''}${box(copy.history,`${visits}<p class="card-foot">${human(actor)&&!registerHome?`<a href="/app/repair-history?assetId=${e(encodeURIComponent(a.id))}">Imported repair history</a> · `:''}<a href="/api/mallet/assets/${e(a.id)}/history.csv">${e(copy.historyCsv)}</a></p>`)}${erase}</div><div class="col">${book}</div></div>`}
}

export function registerBookingPage(state:any,id:string,names:Names) {
 const job=rows(state,'job').find(j=>j.id===id)
 if(!job) return null
 const bookedCategory=category?`<dt>${e(category.label)} at booking</dt><dd>${e(job.asset.category||'Not specified')}</dd>`:''
 return {title:job.title,subtitle:e(copy.booking),body:box(copy.booking,`<dl><dt>${e(copy.record)}</dt><dd><a href="/app/assets/${e(job.assetId)}">${e(job.asset.label)}</a></dd>${bookedCategory}<dt>${e(copy.assignee)}</dt><dd>${e(person(names,job.technicianId))}</dd><dt>${e(copy.resource)}</dt><dd>${e(job.bayId)}</dd><dt>Booked for</dt><dd>${when(job.startAt,job.endAt)}</dd></dl>`)}
}
