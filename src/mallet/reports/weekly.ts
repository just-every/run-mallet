import {fail,rows,type Actor,type State} from '../model'
import {shopTimeZone} from '../promise-zone'
import {salesReport} from './sales'
import {currentShopWeek,shiftShopDay,shopWeek} from './shop-week'
import {ratio,technicianReport} from './technicians'
import {promiseComparison} from './turnaround'

export function weeklyReportSelection(s:State,params:URLSearchParams,now:string) {
 for(const key of params.keys())if(!['week','format'].includes(key)||params.getAll(key).length!==1)fail('INPUT','Choose one shop week and report format.',null,400)
 if(params.has('format')&&params.get('format')!=='csv')fail('INPUT','The supported weekly download format is CSV.',null,400)
 const timeZone=shopTimeZone(s),current=currentShopWeek(now,timeZone)
 const week=shopWeek(params.get('week')??shiftShopDay(current,-7),timeZone)
 if(week.from>=current)fail('INPUT','Choose a completed shop week.',null,400)
 return {week,download:params.get('format')==='csv'}
}

type Hours={soldMilliHours:number,billableMs:number,jobMs:number}
const emptyHours=():Hours=>({soldMilliHours:0,billableMs:0,jobMs:0})
const efficiency=(hours:Hours)=>ratio(hours.soldMilliHours*3600,hours.billableMs,1000)
const repairUrl=(id:string)=>'/app/jobs/'+encodeURIComponent(id)

export function weeklyShopReport(s:State,actor:Actor,week:ReturnType<typeof shopWeek>,now:string,names:Record<string,string>) {
 const {from,to,timeZone}=week
 const {sales:{sources,...sales}}=salesReport(s,new URLSearchParams({from,to}),now)
 const jobs=new Map(rows(s,'job').map(job=>[job.id,job]))
 const promises=new Map(rows(s,'promise').map(promise=>[promise.jobId,promise]))
 const completedRepairs=sources.map(source=>{
  const job=jobs.get(source.jobId)!
  return {...source,title:job.title,promise:source.excluded?null:promiseComparison(job,promises.get(job.id),now)}
 })
 const promisedRepairs=completedRepairs.filter(repair=>repair.promise)
 const onTime=promisedRepairs.filter(repair=>repair.promise!.completionVarianceMs!<=0).length
 const totals=emptyHours()
 const technicians=technicianReport(s,actor,week,now).technicians.filter(row=>row.sold.length||row.intervals.some((entry:{kind:string})=>entry.kind==='job')).map(row=>{
  const {technicianId,soldMilliHours,billableMs,jobMs,efficiencyTenths}=row
  const repairs=new Map<string,Hours>()
  const hoursFor=(jobId:string)=>{
   if(!repairs.has(jobId))repairs.set(jobId,emptyHours())
   return repairs.get(jobId)!
  }
  for(const line of row.sold)hoursFor(line.jobId).soldMilliHours+=line.milliHours
  for(const entry of row.intervals)if(entry.kind==='job'&&entry.jobId){
   const hours=hoursFor(entry.jobId)
   hours.jobMs+=entry.countedMs
   if(entry.category==='billable')hours.billableMs+=entry.countedMs
  }
  totals.soldMilliHours+=soldMilliHours
  totals.billableMs+=billableMs
  totals.jobMs+=jobMs
  return {technicianId,name:Object.hasOwn(names,technicianId)?names[technicianId]:'Former team member',soldMilliHours,billableMs,jobMs,efficiencyTenths,
   repairs:[...repairs].map(([jobId,hours])=>({jobId,jobUrl:repairUrl(jobId),title:jobs.get(jobId)?.title??'Repair order',...hours}))}
 })
 return {period:{from,to,timeZone},generatedAt:now,sales,completedRepairs,
  promises:{onTime,total:promisedRepairs.length,rateTenths:ratio(onTime,promisedRepairs.length,1000)},
  technicianTotals:{...totals,efficiencyTenths:efficiency(totals)},technicians}
}

export type WeeklyShopReport=ReturnType<typeof weeklyShopReport>
