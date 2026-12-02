import {fail} from '../model'
import type {technicianReport} from './technicians'
import type {turnaroundReport} from './turnaround'
import type {FleetStatement} from '../receivables'
import type {WeeklyShopReport} from './weekly'

// CSV is a projection of an already authorized report, never a fresh unscoped read.
const columns=['Record','TechnicianId','JobId','SourceId','Metric','Value','Unit','At','Stage','From','To','Description','JobURL'] as const
type Entry=Partial<Record<typeof columns[number],unknown>>
const jobUrl=(id:string)=>'/app/jobs/'+encodeURIComponent(id)
function cell(value:unknown) {
 const raw=String(value??'')
 // Preserve numeric negatives; neutralize formulas in user-controlled text, including leading whitespace.
 const safe=typeof value==='string'&&(/^[\t\r\n]/.test(raw)||/^\s*[=+@-]/.test(raw))?"'"+raw:raw
 return '"'+safe.replaceAll('"','""')+'"'
}
export function fleetStatementCsv(statement:FleetStatement,origin:string) {
 const url=(path:string)=>new URL(path,origin).href
 const amounts=(row:FleetStatement['totals'])=>[row.invoicedCents,row.creditedCents,row.paidCents,row.excessAppliedCents,row.outstandingCents]
 const metadata=[statement.id,statement.accountName,statement.issuedAt,statement.currency]
 const columns=['Row','Statement ID','Fleet','Issued at (UTC)','Currency','Vehicle','Vehicle ID','Invoice','Invoice revision','Due on (UTC)','Purchase order','Invoiced cents','Credits cents','Net payments cents','Excess applied cents','Open balance cents','Repair URL','Invoice URL','Interval basis','From','To','Custody evidence URL']
 // Keep the download layout of statements issued before identifiers were saved.
 if(statement.vehicles.some(vehicle=>vehicle.identifier!==undefined))columns.push('Vehicle identifier')
 const rows:unknown[][]=[columns]
 for(const vehicle of statement.vehicles){
  const identity=[...metadata,vehicle.vehicle,vehicle.assetId]
  for(const repair of vehicle.repairs){
   const job=jobUrl(repair.jobId),custody=repair.recordedCustody.status==='recorded'
   const interval=custody?repair.recordedCustody:repair.downtime
   rows.push(['Repair',...identity,repair.number,repair.invoiceRevision,repair.dueOn,repair.po,...amounts(repair),
    url(job),url('/app/invoices/'+encodeURIComponent(repair.invoiceId)),interval.label,interval.from,interval.to,
    custody?url(job+'/return#handover-receipt'):'',vehicle.identifier])
  }
  rows.push(['Vehicle total',...identity,'','','','',...amounts(vehicle.totals),'','','','','','',vehicle.identifier])
 }
 rows.push(['Fleet total',...metadata,'','','','','','',...amounts(statement.totals)])
 const width=rows[0].length
 return rows.map(row=>Array.from({length:width},(_,i)=>cell(row[i])).join(',')).join('\r\n')+'\r\n'
}
function document(schema:string,report:{period:{from:string,to:string,timeZone?:string},generatedAt:string},entries:Entry[]) {
 const metadata:Entry[]=[{Record:'metadata',Metric:'schema',Value:schema},{Record:'metadata',Metric:'from',Value:report.period.from},{Record:'metadata',Metric:'to',Value:report.period.to},{Record:'metadata',Metric:'timeZone',Value:report.period.timeZone??'UTC'},{Record:'metadata',Metric:'generatedAt',Value:report.generatedAt}]
 return [columns.map(cell).join(','),...[...metadata,...entries].map(row=>columns.map(key=>cell(row[key])).join(','))].join('\r\n')+'\r\n'
}

export function weeklyShopCsv(report:WeeklyShopReport,origin:string):string {
 const entries:Entry[]=[]
 const summary=(metric:string,value:unknown,unit:string)=>entries.push({Record:'summary',Metric:metric,Value:value,Unit:unit})
 for(const [metric,value] of Object.entries(report.sales))summary(metric,value,metric.endsWith('Cents')?'USD cents':'count')
 summary('onTimePromises',report.promises.onTime,'count')
 summary('completedWithPromise',report.promises.total,'count')
 summary('onTimeRateTenths',report.promises.rateTenths,'tenths of a percent')
 const hourRows=(record:string,hours:WeeklyShopReport['technicianTotals']|Omit<WeeklyShopReport['technicianTotals'],'efficiencyTenths'>,base:Entry={})=>{
  entries.push({...base,Record:record,Metric:'soldMilliHours',Value:hours.soldMilliHours,Unit:'thousandths of an hour'},
   {...base,Record:record,Metric:'billableMs',Value:hours.billableMs,Unit:'milliseconds'},
   {...base,Record:record,Metric:'jobMs',Value:hours.jobMs,Unit:'milliseconds'})
  if('efficiencyTenths' in hours)entries.push({...base,Record:record,Metric:'efficiencyTenths',Value:hours.efficiencyTenths,Unit:'tenths of a percent'})
 }
 hourRows('summary',report.technicianTotals)
 for(const repair of report.completedRepairs){
  const base={JobId:repair.jobId,JobURL:new URL(repair.jobUrl,origin).href,Description:repair.title,At:repair.completedAt}
  entries.push({...base,Record:'completed-repair',Metric:'counted',Value:!repair.excluded})
  if(repair.invoice)entries.push({...base,Record:'sales-source',SourceId:repair.invoice.id,Metric:'netSalesCents',Value:repair.invoice.subtotalCents,Unit:'USD cents'})
  if(repair.promise)entries.push({...base,Record:'promise',SourceId:repair.promise.sourceId,Metric:'completionVarianceMs',Value:repair.promise.completionVarianceMs,Unit:'milliseconds',To:repair.promise.pickupAt})
 }
 for(const tech of report.technicians){
  hourRows('technician',tech,{TechnicianId:tech.technicianId,Description:tech.name})
  for(const repair of tech.repairs)hourRows('technician-repair',repair,{TechnicianId:tech.technicianId,JobId:repair.jobId,JobURL:new URL(repair.jobUrl,origin).href,Description:repair.title})
 }
 return document('mallet-weekly-shop-csv/v1',report,entries)
}

/** Reject unsupported filters rather than silently exporting a broader dataset. */
export function reportFormat(params:URLSearchParams):'json'|'csv'|'xlsx' {
 for(const key of params.keys())if(!['from','to','format'].includes(key)||params.getAll(key).length!==1)fail('INPUT',`Unsupported or repeated report filter: ${key}.`,null,400)
 const format=params.get('format')??'json'
 if(format!=='json'&&format!=='csv'&&format!=='xlsx')fail('INPUT','Choose json, csv or xlsx report format.',null,400)
 return format
}

export function technicianCsv(report:ReturnType<typeof technicianReport>):string {
 const entries:Entry[]=[]
 for(const tech of report.technicians) {
  const base={TechnicianId:tech.technicianId}
  // Missing owner-only properties produce no CSV rows, preserving the existing report boundary.
  for(const metric of ['attendanceMs','breakMs','netAttendanceMs','jobMs','billableMs','nonbillableMs','reworkMs','soldMilliHours','efficiencyTenths','productivityTenths','payCents','unratedMs'])if(metric in tech)entries.push({...base,Record:'summary',Metric:metric,Value:tech[metric],Unit:metric.endsWith('Ms')?'milliseconds':metric.endsWith('Cents')?'USD cents':metric==='soldMilliHours'?'thousandths of an hour':'tenths of a percent'})
  for(const interval of tech.intervals)entries.push({...base,Record:'timer',JobId:interval.jobId,JobURL:interval.jobId?jobUrl(interval.jobId):'',SourceId:interval.id,Metric:'countedMs',Value:interval.countedMs,Unit:'milliseconds',Description:[interval.kind,interval.category,interval.running?'running':'stopped'].filter(Boolean).join(' / ')})
  for(const sold of tech.sold)entries.push({...base,Record:'sold-labor',JobId:sold.jobId,JobURL:jobUrl(sold.jobId),SourceId:sold.estimateId,Metric:sold.lineId,Value:sold.milliHours,Unit:'thousandths of an hour',At:sold.decidedAt,Description:sold.description})
  for(const assignment of tech.assignments)entries.push({...base,Record:'assignment',JobId:assignment.jobId,JobURL:jobUrl(assignment.jobId),At:assignment.at,Metric:assignment.kind,Value:assignment.to,Description:assignment.from??''})
 }
 entries.unshift({Record:'definition',Metric:'coverage',Value:'Current native timers, approved corrections and authorized labor. UTC inclusive dates; null ratios are blank. No migrated-history completeness claim. Full timer revisions and corrections remain in JSON.'})
 return document('mallet-technician-csv/v1',report,entries)
}

export function turnaroundCsv(report:ReturnType<typeof turnaroundReport>):string {
 const entries:Entry[]=[{Record:'definition',Metric:'coverage',Value:report.coverage}]
 for(const [metric,value] of Object.entries(report.metrics))if(report.fullVisibility||['inspections','inspectionsComplete','dviCompletionRateTenths'].includes(metric))entries.push({Record:'outcome-summary',Metric:metric,Value:value,Unit:metric.endsWith('Tenths')?'tenths of a percent':'count'})
 for(const a of report.appointments)entries.push({Record:'attendance',SourceId:a.id,At:a.startAt,Metric:'observedAttendance',Value:a.attendance?.outcome??'',Description:a.attendance?.evidence??'Not recorded'})
 for(const repair of report.repairs) {
  const base={JobId:repair.jobId,JobURL:jobUrl(repair.jobId),Description:repair.title}
  entries.push({...base,Record:'repair',Metric:'historyComplete',Value:repair.historyComplete,At:repair.observedFrom??'',Stage:repair.stage,From:repair.createdAt,To:repair.endedAt})
  for(const metric of ['cycleMs','elapsedMs'] as const)entries.push({...base,Record:'summary',Metric:metric,Value:repair[metric],Unit:'milliseconds'})
  for(const interval of repair.intervals)entries.push({...base,Record:'stage',SourceId:interval.stageEventId,Metric:'durationMs',Value:interval.durationMs,Unit:'milliseconds',Stage:interval.stage,From:interval.from,To:interval.to})
  for(const [stage,value] of Object.entries(repair.stageTotalsMs))entries.push({...base,Record:'stage-total',Stage:stage,Metric:'durationMs',Value:value,Unit:'milliseconds'})
  if(repair.promise) {
   const promise=repair.promise
   entries.push({...base,Record:'promise',SourceId:promise.sourceId,Metric:'completionVarianceMs',Value:promise.completionVarianceMs,Unit:'milliseconds',At:promise.pickupAt}, {...base,Record:'promise',SourceId:promise.sourceId,Metric:'overdue',Value:promise.overdue,At:promise.pickupAt})
  }
 }
 return document('mallet-turnaround-csv/v1',report,entries)
}
