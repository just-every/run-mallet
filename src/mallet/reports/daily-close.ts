import {fail,integer,put,rows,text,who,type Handler,type Row,type State} from '../model'
import {shopTimeZone} from '../promise-zone'
import {closeSources,type CloseSource} from './daily-close-sources'
import {summarizeClose} from './daily-close-totals.mjs'

export const dailyClosePagePath='/app/reports/daily-close'
export const dailyCloseApiPath='/api/mallet/reports/daily-close'
export const dailyCloseCommands=['dailyClose.issue','dailyClose.correct']
const schema='mallet-daily-close/v1'

type CloseDay = {day:string;timeZone:string}
type CloseReport = CloseDay & {
 sources:CloseSource[]
 totals:ReturnType<typeof summarizeClose>
}
type IssuedClose = Row & CloseReport & {schema:typeof schema;currency:'USD';issuedAt:string;issuedBy:{id:string;name:string}}
type CloseCorrection = Row & {day:string;closeId:string;source:CloseSource;reason:string;at:string;by:{id:string;name:string}}

function closeDay(value:unknown,label:string) {
 const day=text(value,label,10),instant=Date.parse(day+'T00:00:00Z')
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(instant)||new Date(instant).toISOString().slice(0,10)!==day||day.startsWith('0000'))
  fail('INPUT',`Choose a real calendar date for ${label}.`,null,400)
 return day
}

function dayOf(timeZone:string){
 const formatter=new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'})
 return (instant:string)=>{
  const parsed=Date.parse(instant)
  if(!Number.isFinite(parsed))return ''
  const parts=Object.fromEntries(formatter.formatToParts(parsed).map(part=>[part.type,part.value]))
  return `${parts.year.padStart(4,'0')}-${parts.month}-${parts.day}`
 }
}

export const dailyCloseHref=(day:string)=>dailyClosePagePath+'?'+new URLSearchParams({day})
const issuedCloses=(s:State)=>(s.records.dailyClose??[]) as IssuedClose[]
const issuedClose=(s:State,day:string)=>issuedCloses(s).find(close=>close.day===day)??null
const corrections=(s:State)=>(s.records.dailyCloseCorrection??[]) as CloseCorrection[]

function preview(s:State,date:CloseDay):CloseReport {
 const localDate=dayOf(date.timeZone)
 const alreadyIssued=new Set(issuedCloses(s).flatMap(close=>close.sources.map(source=>source.key)))
 const sources=closeSources(s,at=>localDate(at)===date.day).filter(source=>!alreadyIssued.has(source.key))
 return {...date,sources,totals:summarizeClose(sources)}
}

export function dailyCloseReport(s:State,params:URLSearchParams,now=new Date().toISOString()) {
 for(const key of params.keys())if(!['day','sourceDay'].includes(key)||params.getAll(key).length!==1)
  fail('INPUT','Choose one shop day and, optionally, one correction source day.',null,400)
 const shopZone=shopTimeZone(s)
 const day=closeDay(params.get('day')??dayOf(shopZone)(now),'shop day')
 const issued=issuedClose(s,day),timeZone=issued?.timeZone??shopZone,date={day,timeZone}
 const localDate=dayOf(timeZone),today=localDate(now)
 const sourceDay=params.has('sourceDay')?closeDay(params.get('sourceDay'),'correction source day'):today
 const savedCorrections=corrections(s)
 const usedKeys=new Set([...(issued?.sources??[]).map(source=>source.key),...savedCorrections.map(correction=>correction.source.key)])
 const correctionOptions=issued?closeSources(s,at=>at>=issued.issuedAt&&localDate(at)===sourceDay)
  .filter(source=>!usedKeys.has(source.key)):[]
 return {schema,currency:'USD',...date,today,sourceDay,version:s.version,issued,
  preview:issued?null:preview(s,date),correctionOptions,
  corrections:savedCorrections.filter(correction=>correction.closeId===issued?.id)
   .sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id))}
}

export function dailyCloseSnapshot(s:State,params:URLSearchParams) {
 for(const key of params.keys())if(key!=='day'||params.getAll(key).length!==1)fail('INPUT','Choose one issued shop day.',null,400)
 const day=closeDay(params.get('day'),'shop day'),issued=issuedClose(s,day)
 if(!issued)fail('CLOSE_NOT_ISSUED','Issue this shop day before downloading it.',null,404)
 return issued
}

export const dailyClose:Handler=(c,command,input)=>{
 if(!dailyCloseCommands.includes(command))return
 if(c.actor.role!=='owner')fail('FORBIDDEN','The current owner issues shop closes and records corrections.',null,403)
 const day=closeDay(input.day,'shop day'),issued=issuedClose(c.s,day)
 if(command==='dailyClose.issue'){
  if(input.confirm!=='issue-close')fail('INPUT','Confirm issuance of the reviewed shop day.',null,400)
  if(issued)return issued
  const timeZone=shopTimeZone(c.s)
  if(day>dayOf(timeZone)(c.now))fail('INPUT','Choose today or an earlier shop day.',null,400)
  if(integer(input.version,'report version',0,Number.MAX_SAFE_INTEGER)!==c.s.version)
   fail('CLOSE_CHANGED','Shop records changed. Review the updated close before issuing.')
  return put(c.s,'dailyClose',{schema,currency:'USD',...preview(c.s,{day,timeZone}),issuedAt:c.now,issuedBy:who(c)})
 }

 if(!issued)fail('CLOSE_NOT_ISSUED','Issue the shop day before recording corrections.',null,404)
 const key=text(input.sourceKey,'correction source'),reason=text(input.reason,'correction reason',500)
 const prior=corrections(c.s).find(correction=>correction.source.key===key)
 if(prior){
  if(prior.closeId===issued.id&&prior.reason===reason)return prior
  fail('CLOSE_SOURCE_USED','This source already has a recorded close correction.')
 }
 if(issued.sources.some(source=>source.key===key))fail('CLOSE_SOURCE_USED','This source is already in the issued snapshot.')
 const source=closeSources(c.s,at=>at>=issued.issuedAt).find(source=>source.key===key)
 if(!source)fail('CLOSE_SOURCE_REQUIRED','Choose a source record entered since this close was issued.',null,400)
 return put(c.s,'dailyCloseCorrection',{day,closeId:issued.id,source,reason,at:c.now,by:who(c)})
}
