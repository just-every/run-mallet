// The Shop Board (/app): the bays, the work an agent prepared for a person, every open repair order in its column,
// and the selected repair order beside them with the decision it waits on. Visual authority: the owner-picked
// app look (desk 17 Oct, app-1536.png).
import {e,form,money,badge,status,initials,nobr,person,rows,when,select,field,type Names} from './common'
import {icon} from './icons'
import {columns,repair,waiting,clock,hrs,eventNames,type Repair} from './repair'
import {human,type Actor} from '../auth'
import {currentPromise} from '../promises'
import {estimateLabel,estimateName,openRepair,quantityText,repairLines,type RepairLines,type WorkLine} from './repair-lines'
import {repairBoard,stages,priorities,type BoardFilter,type Card} from '../flow'

const bayNumber=(bay:string)=>Number(bay.match(/\d+/)?.[0]??999)

function bays(open:Repair[],names:Names) {
 const ids=[...new Set(open.map(r=>String(r.job.bayId)))].sort((a,b)=>bayNumber(a)-bayNumber(b)||a.localeCompare(b))
 if(!ids.length)return ''
 const now=Date.now()
 return `<section class="bays" aria-label="Bays">${ids.map(id=>{
  const visits=open.filter(x=>x.job.bayId===id).sort((a,b)=>a.job.startAt.localeCompare(b.job.startAt))
  // Recorded work can outlive its booked interval. Keep the next boundary even while showing that work.
  const r=visits.findLast(x=>x.runningTimers>0)??visits.findLast(x=>x.job.status==='working')
  const slot=visits.find(x=>x.job.status==='booked'&&!x.runningTimers&&now<Date.parse(x.job.endAt))?.job
  const reserved=slot&&Date.parse(slot.startAt)<=now
  const change=slot?` data-bay-change-at="${Date.parse(reserved?slot.endAt:slot.startAt)}"`:''
  const label=`<strong>${e(id)}</strong>`
  const reservation=reserved?`<span>Reserved · ${e(person(names,slot.technicianId))}</span> <span class="muted">${when(slot.startAt,slot.endAt)}</span>`:''
  if(!r)return reserved
   ?`<a class="bay"${change} href="/app?ro=${e(slot.id)}#ro">${label}${reservation}</a>`
   :`<div class="bay"${change}>${label}<p class="muted">No active work</p></div>`
  const live=r.runningTimers?` data-running-timers="${r.runningTimers}" data-elapsed-ms="${Math.round(r.clocked*3600000)}"`:''
  const elapsed=`<span data-clock>${clock(r.clocked)}</span>`
  const work=`<span>${reserved?'Work · ':''}${e(person(names,r.job.technicianId))}</span> <span class="muted">${hrs(r.sold)} sold · clocked ${elapsed}</span>${r.sold?`<progress aria-label="Clocked hours against sold labor" max="${r.sold}" value="${Math.min(r.clocked,r.sold)}">${clock(r.clocked)}</progress>`:''}`
  if(reserved)return `<div class="bay"${change}${live}>${label}<a href="/app?ro=${e(slot.id)}#ro">${reservation}</a><a href="/app?ro=${e(r.job.id)}#ro">${work}</a></div>`
  return `<a class="bay"${change}${live} href="/app?ro=${e(r.job.id)}#ro">${label}${work}</a>`
 }).join('')}</section>`
}

function advisor(state:any) {
 const w=waiting(state)
 if(!w.total)return ''
 const parts=[[w.estimates.length,'estimate'],[w.plans.length,'dispatch plan'],[w.invoices.length,'invoice draft']].filter(([n])=>n).map(([n,label])=>`${n} ${label}${n===1?'':'s'}`)
 const list=parts.length>1?`${parts.slice(0,-1).join(', ')} and ${parts.at(-1)}`:parts[0]
 return `<section class="advisor" aria-label="Prepared by an agent">${icon('spark','spark')}<p><strong>${e(w.agent)}:</strong> prepared ${e(list)}, nothing shared.</p><p class="approval"><i class="dot" aria-hidden="true"></i>${w.total} change${w.total===1?' needs':'s need'} approval</p><a class="button quiet" href="/app?ro=${e(w.jobIds[0])}#ro">Review</a></section>`
}

const priorityTone={urgent:'red',high:'amber',normal:''} as const
const due=(c:Card)=>c.due.kind==='promise'?`${c.promiseStatus==='overdue'?'Promise overdue':'Promise'} ${when(c.due.at,undefined,'short')}`:`Booked until ${when(c.due.at,undefined,'short')}`
const card=(r:Repair,c:Card,names:Names,selected:boolean,query:string)=>{const tech=person(names,r.job.technicianId);return `<a class="ro${selected?' selected':''}${c.priority!=='normal'?` ${c.priority}`:''}" href="/app?${query}ro=${e(r.job.id)}#ro"${selected?' aria-current="true"':''} data-stage="${e(c.stage)}"><span class="ro-head"><strong>${e(r.job.bayId)}</strong>${when(r.job.startAt,undefined,'card')}</span>${c.priority!=='normal'?`<span class="ro-priority">${badge(c.priority==='urgent'?'Urgent':'High priority',priorityTone[c.priority as keyof typeof priorityTone])}</span>`:''}<span class="ro-vehicle">${nobr(r.asset?.label)}</span><span>${nobr(r.asset?.customerName)}</span><span class="ro-title" title="${e(r.job.title)}">${nobr(r.job.title)}</span><span class="tech" title="${e(tech)}"><span class="avatar" aria-hidden="true">${e(initials(tech))}</span><span class="tech-name">${e(tech)}${c.helpers.length?` +${c.helpers.length}`:''}</span></span>${c.stage==='closed'?'':`<span class="ro-due${c.promiseStatus==='overdue'?' late':''}">${due(c)}</span>`}${badge(r.chip[0],r.chip[1])}${c.blockers.length?`<span class="ro-blockers"><span>${e(c.blockers[0])}</span>${c.blockers.length>1?`<span class="muted"> +${c.blockers.length-1} more</span>`:''}</span>`:''}</a>`}

const LIMIT=5
function board(all:Repair[],state:any,names:Names,filter:BoardFilter,selected?:string) {
 const view=repairBoard(state,new Date().toISOString(),filter),byId=new Map(all.map(r=>[r.job.id,r]))
 const query=new URLSearchParams(Object.entries({technician:filter.technicianId,stage:filter.stage,priority:filter.priority,due:filter.due,q:filter.q}).filter(([,v])=>v) as [string,string][]).toString(),prefix=query?query+'&':''
 const focused=!!filter.stage
 return `<section class="board" id="board" aria-label="Repair orders by stage">${view.stages.filter(s=>!focused||s.id===filter.stage).map(({id,label,cards})=>{
  const shown=focused?cards:cards.slice(0,LIMIT)
  if(selected&&!shown.some(c=>c.jobId===selected)){const pick=cards.find(c=>c.jobId===selected);if(pick)shown.splice(LIMIT-1,1,pick)}
  return `<section class="column stage-${id}" data-stage="${id}"><h2>${e(label)} <span>${cards.length}</span></h2>${shown.map(c=>card(byId.get(c.jobId)!,c,names,c.jobId===selected,prefix)).join('')||'<p class="column-empty">Nothing here</p>'}${cards.length>shown.length?`<a class="more" href="/app?${e(new URLSearchParams({...Object.fromEntries(new URLSearchParams(query)),stage:id}).toString())}#board">+ ${cards.length-shown.length} more ${e(label.toLowerCase())}</a>`:''}</section>`
 }).join('')}</section>`
}

// GET filters: one technician (lead or helper), stage, priority, customer-promise status and free-text search.
function filters(state:any,names:Names,filter:BoardFilter) {
 const techs=[...new Set(rows(state,'job').flatMap((j:any)=>[j.technicianId,...(j.helpers??[])]))].map(id=>[String(id),person(names,id)] as [string,string]).sort((a,b)=>a[1].localeCompare(b[1]))
 const label=(id:string)=>id[0].toUpperCase()+id.slice(1)
 return `<form class="board-filters" method="get" action="/app" role="search" aria-label="Filter the board">${select('Technician','technician',[['','Everyone'],...techs],filter.technicianId??'')}${select('Stage','stage',[['','All stages'],...stages.map(([id,l])=>[id,l] as [string,string])],filter.stage??'')}${select('Priority','priority',[['','Any priority'],...priorities.map(p=>[p,label(p)] as [string,string])],filter.priority??'')}${select('Customer promise','due',[['','Any'],['overdue','Overdue'],['at-risk','At risk'],['on-plan','On plan'],['no-promise','No promise']],filter.due??'')}${field('Search','q','search',filter.q??'','placeholder="Customer, vehicle, plate or VIN, invoice"')}<button type="submit">Filter</button>${Object.values(filter).some(Boolean)?'<a class="button quiet" href="/app#board">Clear</a>':''}</form>`
}

function activity(state:any) {
 const events=[...rows(state,'event')].filter(v=>v.jobId).sort((a,b)=>b.at.localeCompare(a.at)).slice(0,4)
 if(!events.length)return ''
 const job=(id:string)=>rows(state,'job').find(j=>j.id===id)
 return `<section class="activity" aria-label="Recent activity"><h2>Recent activity</h2>${events.map(v=>`<p>${icon('clock')}${when(v.at,undefined,'short')}<span><a href="/app?ro=${e(v.jobId)}#ro">${e(eventNames[v.kind]??v.kind)}</a> · ${e(job(v.jobId)?.asset?.label)} · ${e(v.actor?.name)}</span></p>`).join('')}</section>`
}

// The sales tax a total includes, at the rate frozen on its lines (the shop's rate when they were priced).
const taxRate=(lines:any[])=>{const rates=[...new Set(lines.filter(l=>l.taxable).map(l=>l.taxRatePercent))];return rates.length===1?`${e(rates[0])}% sales tax`:rates.length?'sales tax':'no sales tax'}

const line=(l:any,mark:'yes'|'no'|'',meta:string)=>`<div class="workrow">${mark?`<span class="mark ${mark}" aria-hidden="true"></span>`:'<span></span>'}<p><span>${e(l.description)}</span><small>${meta}</small></p><strong class="amount">${money(l.subtotalCents)}</strong></div>`

function approvedLine(item:WorkLine,open:boolean){
 const {line:l,recorded,replacements,remaining,hold}=item
 const detail=[`Authorized ${quantityText(l,l.quantityMilli)} · ${quantityText(l,recorded)} recorded`]
 for(const target of replacements)detail.push(`${quantityText(l,target.line.quantityMilli)} moved to ${e(estimateName(target.estimate))}`)
 if(remaining)detail.push(`${quantityText(l,remaining)} ${!open?'unused':hold?'awaiting receipt':'remaining'}`)
 return line(l,'yes',detail.join(' · '))
}

// Each decision has its own total. Adding them would double-count transferred units.
function estimateOverview(job:any,view:RepairLines) {
 return view.quotes.map(q=>{
  const rev=q.revisions.at(-1),obsolete=view.superseded.has(q.id),open=openRepair(job)
  const heading=`<h3><a href="/app/jobs/${e(job.id)}#estimate-${e(q.id)}">${e(estimateLabel(q,rev.n))}</a></h3>`
  if(obsolete)return `<section class="worksection">${heading}<p class="muted">Superseded substitute · reference only</p></section>`
  const pending=!open?'Closed without a decision':q.status==='draft'?'Needs shop approval':q.status==='approved'?'Ready to share':'Waiting for customer decision'
  const items=view.items(q).map(item=>{
   const l=item.line
   if(!q.authorisation)return line(l,'',`${pending} · ${quantityText(l,l.quantityMilli)}`)
   return item.authorized?approvedLine(item,open):line(l,'no','Declined')
  }).join('')
  return `<section class="worksection">${heading}${items}</section>`
 }).join('')
}

function detail(r:Repair,state:any,names:Names,actor:Actor,picked:boolean,view:RepairLines) {
 const {job,asset,estimate,rev}=r,manager=human(actor),auth=estimate?.authorisation
 const quoted='<p class="muted">Quoted subtotals before tax. Only recorded quantities go on the invoice.</p>'
 let work=''
 if(view.quotes.length>1)work=quoted+estimateOverview(job,view)
 else if(auth){
  const yes=view.items(estimate).filter(l=>l.authorized),no=view.items(estimate).filter(l=>!l.authorized)
  const at=`${when(auth.at,undefined,'short')} · ${e(auth.method)}`
  work=quoted+`<section class="worksection"><h3>Customer decision · revision ${e(rev.n)}</h3><p>${at}</p>${yes.map(item=>approvedLine(item,openRepair(job))).join('')}${no.length?`<h3>Declined work</h3>${no.map(item=>line(item.line,'no','Declined')).join('')}`:''}<p class="total">Authorized total <strong>${money(auth.totals.totalCents)}</strong> including ${taxRate(yes.map(item=>item.line))}</p></section>`
 } else if(estimate) work=`<section class="worksection"><div class="section-head"><h3>Estimate, revision ${e(rev.n)}</h3>${status(estimate.status)}</div>${rev.lines.map((l:any)=>line(l,'',`${e(l.quantity)} × ${money(l.unitCents-(l.unitDiscountCents??0))} before tax`)).join('')}<p class="total">Total <strong>${money(rev.totals.totalCents)}</strong> including ${taxRate(rev.lines)}</p></section>`
 else work='<section class="worksection"><h3>Estimate</h3><p class="muted">No estimate prepared yet.</p></section>'
 if(estimate?.revisions.length>1)work+=`<p><a href="/app/jobs/${e(job.id)}#estimate-${e(estimate.id)}-r${e(estimate.revisions.at(-2).n)}">Compare with the previous estimate</a></p>`
 if(r.invoice)work+=`<p><a href="/app/jobs/${e(job.id)}#invoice">${r.invoice.status==='draft'?'Draft invoice':'Handover invoice'} ${e(r.invoice.number)} · ${money(r.invoice.totals.totalCents)}</a></p>`
 const plan=r.plans[0]
 let decide=''
 if(plan){
  const pickup=currentPromise(state,job.id)?.revisions.at(-1)?.pickupAt
  const end=pickup??job.endAt,late=plan.plan.endAt>end
  decide=`<section class="decision"><h3 class="issue">Dispatch needs approval</h3><div class="workrow issue-row"><span class="mark issue" aria-hidden="true"></span><p><span>${e(plan.reason)}</span><small>Prepared by ${e(plan.preparedBy.name)} · ${when(plan.preparedAt,undefined,'short')}</small></p></div>${late?`<div class="risk">${icon('alert')}<p><strong>Finishes after ${pickup?'promised pickup':'the booked slot'}</strong>${pickup?'Promised pickup':'Booked until'} ${when(end,undefined,'short')}; the plan finishes ${when(plan.plan.endAt,undefined,'short')}.</p></div>`:''}<h3>Options</h3><div class="option chosen"><p class="option-top"><strong>Approve the plan</strong><span class="cost">${e(plan.plan.bayId)} · ${e(person(names,plan.plan.technicianId))}</span></p><p>${when(plan.plan.startAt,plan.plan.endAt)}</p></div><div class="option"><p class="option-top"><strong>Keep as is</strong><span class="cost">No change</span></p><p>${e(job.bayId)} · ${e(person(names,job.technicianId))} · ${when(job.startAt,job.endAt,'short')}</p></div>${manager?`<div class="actions">${form('dispatch.approve','',`Apply`,{proposalId:plan.id,version:plan.version})}<a class="button" href="/app?ro=none#board">Keep as is</a></div><p class="muted">Bay and technician availability is checked again when you apply.</p>`:''}</section>`
 } else if(estimate?.status==='draft'&&manager&&openRepair(job)) decide=`<section class="decision"><h3>Needs a decision</h3><p class="muted">Prepared by ${e(rev.preparedBy.name)} · ${when(rev.preparedAt,undefined,'short')}. Approve this exact revision before it is shared with ${e(asset?.customerName)}.</p><div class="actions">${form('estimate.approve','','Approve estimate',{estimateId:estimate.id,version:estimate.version,revision:rev.n})}<a class="button" href="/app/jobs/${e(job.id)}">Open repair order</a></div></section>`
 const events=rows(state,'event').filter(v=>v.jobId===job.id).sort((a,b)=>b.at.localeCompare(a.at)).slice(0,3)
 const recent=events.length?`<section class="recent"><h3>Latest on this repair order</h3>${events.map(v=>`<p>${icon('clock')}${when(v.at,undefined,'short')}<span>${e(eventNames[v.kind]??v.kind)} · ${e(v.actor?.name)}</span></p>`).join('')}</section>`:''
 const pill=r.chip[1]?badge(r.chip[0],r.chip[1]):status(job.status)
 return `<aside class="detail${picked?' picked':''}" id="ro" aria-label="Selected repair order"><div class="detail-title"><h2>${nobr(asset?.label)}</h2><a class="close" href="/app?ro=none#board" aria-label="Close">${icon('close')}</a></div><div class="detail-pill">${pill}</div><p class="owner">${e(asset?.customerName)}</p><p class="contact"><span>${icon('car')}${e(asset?.identifier)}</span>${asset?.customerEmail?`<span>${icon('mail')}${e(asset.customerEmail)}</span>`:''}</p><nav class="tabs" aria-label="Repair order"><a aria-current="page" href="/app?ro=${e(job.id)}#ro">Overview</a><a href="/app/jobs/${e(job.id)}">Repair order</a><a href="/app/assets/${e(job.assetId)}">History</a></nav><p class="job-line"><strong>${e(job.title)}</strong>${e(job.bayId)} · ${e(person(names,job.technicianId))} · ${when(job.startAt,job.endAt)}</p>${work}${decide}${recent}</aside>`
}

export function shopBoard(state:any,actor:Actor,names:Names,ro:string|null,filter:BoardFilter={}) {
 const jobs=rows(state,'job'),all=jobs.map(j=>repair(state,j)),open=all.filter(r=>r.column!=='closed')
 const subtitle=`${open.length} open repair order${open.length===1?'':'s'} <span aria-hidden="true">·</span> ${open.filter(r=>r.job.status==='working').length} in the bays`
 if(!jobs.length){
  const body=`<section class="card empty-board"><img src="/brand/mark.svg" alt="" width="64" height="64"><h2>No open repair orders</h2><p>Add a customer’s vehicle, then book its first visit. Each repair order then moves across the board from intake to closed.</p>${human(actor)?'<a class="button primary" href="/app/customers#add">New repair order</a>':''}</section>${activity(state)}`
  return {subtitle,body,aside:''}
 }
 // ?ro=none closes the panel (its ×, or Keep as is); otherwise the chosen repair order, else the first decision waiting.
 const w=waiting(state),chosen=ro==='none'?undefined:(ro&&all.find(r=>r.job.id===ro))||all.find(r=>r.job.id===w.jobIds[0])
 return {subtitle,body:`${bays(open,names)}${advisor(state)}${filters(state,names,filter)}${board(all,state,names,filter,chosen?.job.id)}<div class="bottom">${activity(state)}</div>`,aside:chosen?detail(chosen,state,names,actor,!!ro,repairLines(state,chosen.job)):''}
}
