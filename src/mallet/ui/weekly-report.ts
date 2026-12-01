import type {WeeklyShopReport} from '../reports/weekly'
import {box,e,field,form,linkRow,money,when} from './common'
import {reportDeliveryOutcome} from './report-filters'

const pagePath='/app/reports/weekly'
const weekPath=(from:string)=>`${pagePath}?week=${encodeURIComponent(from)}`
const downloadPath=(from:string)=>weekPath(from)+'&format=csv'
const percent=(tenths:number|null)=>tenths===null?'Unavailable':(tenths/10).toFixed(1)+'%'
const hours=(ms:number)=>(ms/3_600_000).toFixed(2)
const sold=(milliHours:number)=>(milliHours/1000).toFixed(3)
const hoursSummary=(row:WeeklyShopReport['technicianTotals'])=>`${sold(row.soldMilliHours)} h sold · ${hours(row.billableMs)} h billable · ${hours(row.jobMs)} h clocked on repairs · ${percent(row.efficiencyTenths)} efficiency`

function highlights(report:WeeklyShopReport){
 const {sales,promises}=report
 return [
  {label:'Car count',value:String(sales.completedVehicleCount),anchor:'completed-repairs'},
  {label:'Average repair order',value:sales.averageRepairOrderCents===null?'Unavailable':money(sales.averageRepairOrderCents),anchor:'completed-repairs'},
  {label:'Net sales',value:money(sales.netSalesCents),anchor:'completed-repairs'},
  {label:'On-time pickup promises',value:`${promises.onTime} of ${promises.total} (${percent(promises.rateTenths)})`,anchor:'pickup-promises'},
 ]
}

export function weeklyShopEmail(report:WeeklyShopReport,origin:string,attached:boolean){
 const {from,to,timeZone}=report.period
 const url=new URL(weekPath(from),origin).href
 const subject=`Weekly shop report · ${from} to ${to}`
 const lines=[`${from} through ${to} (${timeZone})`,...highlights(report).map(m=>`${m.label}: ${m.value}`),`Shop technician hours: ${hoursSummary(report.technicianTotals)}`]
 const download=new URL(downloadPath(from),origin).href
 const csvText=attached?'The attached CSV includes technician detail and repair links.':`Download the weekly CSV: ${download}`
 const csvHtml=attached?e(csvText):`<a href="${e(download)}">Download the weekly CSV</a>`
 return {subject,text:[...lines,`Open the report and source repair orders: ${url}`,csvText].join('\n'),
  html:lines.map(line=>`<p>${e(line)}</p>`).join('')+`<p><a href="${e(url)}">Open the report and source repair orders</a></p><p>${csvHtml}</p>`}
}

function schedulePanel(schedule:any,timeZone:string){
 const latest=schedule?.deliveries[0]
 const unknown=latest?.status==='unconfirmed'&&latest.dueAt===schedule.nextDueAt
 const values={report:'weekly',...(schedule?{filterId:schedule.id,version:schedule.version}:{})}
 const consent='I consent to one weekly shop report at my current owner email.'
 const controls=schedule?.localScheduleActive?form('reportFilter.schedule','','Turn off weekly email',{...values,evidence:'Owner turned off weekly shop report email.'}):
  form('reportFilter.schedule',`<label><input type="checkbox" name="consent" value="yes" required> ${e(consent)}</label>`,'Enable weekly email',{...values,active:'yes',evidence:consent})
 const status=schedule?.localScheduleActive?(unknown?'Paused pending a known handoff outcome':'Active'):'Off'
 const next=schedule?.nextDueAt&&!unknown?`<p>Next scheduled occurrence: ${when(schedule.nextDueAt)}</p>`:''
 const last=latest?`<p>Last attempt: ${when(latest.at)} · ${e(reportDeliveryOutcome(latest.status))}</p>`:'<p>No email attempt recorded.</p>'
 return box('Weekly email',`<p>Send each completed Monday–Sunday report to your current owner email after the week ends in ${e(timeZone)}. Enable again after changing the shop time zone.</p><p>Status: ${status}</p>${next}${last}${controls}`)
}

export function weeklyShopReportPage(report:WeeklyShopReport,schedule:any){
 const {from,to,timeZone}=report.period
 const metrics=highlights(report).map(m=>`<dt>${e(m.label)}</dt><dd><a href="#${m.anchor}">${e(m.value)}</a></dd>`).join('')
 const controls=`<form method="get" action="${pagePath}">${field('Week starting Monday','week','date',from,'required')}<button>Show week</button></form>`
 const sales=report.completedRepairs.map(r=>linkRow(r.jobUrl,r.title,r.excluded?'Fully credited':r.invoice?e(money(r.invoice.subtotalCents))+' pretax':'No approved invoice'))
 const promises=report.completedRepairs.flatMap(r=>r.promise?[linkRow(r.jobUrl,r.title,r.promise.completionVarianceMs!<=0?'On time':'Late')]:[])
 const repairList=(links:string[])=>links.length?`<ul class="list">${links.join('')}</ul>`:'<p>No contributing repair orders.</p>'
 const technicians=report.technicians.map(t=>`<details><summary>${e(t.name)} · ${e(hoursSummary(t))}</summary>${repairList(t.repairs.map(r=>linkRow(r.jobUrl,r.title,e(`${sold(r.soldMilliHours)} h sold · ${hours(r.billableMs)} h billable · ${hours(r.jobMs)} h clocked`))))}</details>`).join('')
 return `<div class="narrow">${box('Completed shop week',`${controls}<p>${e(from)} through ${e(to)} · ${e(timeZone)}</p><p><a href="${e(downloadPath(from))}">Download weekly CSV</a></p><dl>${metrics}<dt>Technician hours</dt><dd><a href="#technician-hours">${e(hoursSummary(report.technicianTotals))}</a></dd></dl>`)}
 ${schedulePanel(schedule,timeZone)}
 ${box('Completed repairs and sales','<p>Car count uses completed repairs except fully credited invoices. Net sales are pretax after credits. Average repair order uses completed repairs with a counted invoice.</p>'+repairList(sales),{id:'completed-repairs'})}
 ${box('Pickup promises','<p>Completion at or before the pickup promise in force at completion counts as on time. The rate uses counted repairs with a recorded promise.</p>'+repairList(promises),{id:'pickup-promises'})}
 ${box('Technician hours','<p>Sold labor uses customer decision time. Clocked job time is clipped to the shop week. Efficiency divides sold hours by billable clocked hours.</p>'+(technicians||'<p>No sold or clocked job hours this week.</p>'),{id:'technician-hours'})}</div>`
}
