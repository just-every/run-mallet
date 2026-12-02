import {bump,choice,expectVersion,fail,find,put,rows,text,type Handler,type Row,type State} from './model'

const subjects=['job','stockItem','handover'] as const
export type PrintSubject=typeof subjects[number]
export const printFormats={
 dymo:'DYMO · 2⅛ × 1 in',
 zebra:'Zebra · 2 × 1 in',
 star:'Star · 80 mm roll (72 mm printable)',
} as const
type PrintFormat=keyof typeof printFormats
const outcomes=['printed','failed'] as const
type PrintOutcome=typeof outcomes[number]
export const formatsFor=(subject:PrintSubject):readonly PrintFormat[]=>subject==='handover'?['star']:['dymo','zebra']
export type CounterPrint=Row&{
 subject:PrintSubject;subjectId:string;format:PrintFormat;code:string|null
 attempt:number;status:'pending'|PrintOutcome
 previousAttempts?:{format:PrintFormat;status:PrintOutcome}[]
}

export const printPath=(job:CounterPrint)=>`/app/counter-print/${encodeURIComponent(job.id)}`
export const partLabelPath=(id:string)=>`/app/inventory?part=${encodeURIComponent(id)}#part-labels`
export const counterPrintFor=(s:State,subject:PrintSubject,id:string)=>
 (rows(s,'counterPrint') as CounterPrint[]).find(job=>job.subject===subject&&job.subjectId===id)

export function scanCounterLabel(s:State,value:unknown){
 const code=text(value,'label barcode',32)
 const job=(rows(s,'counterPrint') as CounterPrint[]).find(job=>job.code===code)
 if(!job)fail('NOT_FOUND','No repair or part matches that Mallet label.',null,404)
 const source=find(s,job.subject,job.subjectId)
 return job.subject==='job'?`/app/jobs/${encodeURIComponent(source.id)}`:partLabelPath(source.id)
}

export const counterPrintCommands=['counterPrint.start','counterPrint.outcome']
export const counterPrint:Handler=({s,actor},command,p)=>{
 if(!counterPrintCommands.includes(command))return
 if(!['owner','admin'].includes(actor.role)||actor.staffRole)fail('FORBIDDEN','Shop managers can manage counter prints.',null,403)
 if(command==='counterPrint.outcome'){
  const job=find(s,'counterPrint',p.printId) as CounterPrint
  find(s,job.subject,job.subjectId)
  expectVersion(job,p.version)
  if(job.status!=='pending')fail('PRINT_CLOSED','This print attempt already has an outcome.')
  return bump(s,'counterPrint',job,{status:choice(p.status,outcomes,'print outcome')})
 }

 const subject=choice(p.subject,subjects,'print document'),source=find(s,subject,p.subjectId)
 const format=choice(p.format,formatsFor(subject),'paper size')
 const existing=counterPrintFor(s,subject,source.id)
 if(existing){
  // A duplicate first submission can reopen its pending job, but it cannot start a new attempt.
  if(p.version===undefined&&existing.status==='pending'&&existing.format===format)return existing
  expectVersion(existing,p.version)
  if(existing.status==='pending')fail('PRINT_PENDING','Record the pending attempt’s outcome before starting another.')
  const previousAttempts=[...existing.previousAttempts??[],{format:existing.format,status:existing.status}]
  return bump(s,'counterPrint',existing,{format,attempt:existing.attempt+1,status:'pending',previousAttempts})
 }
 if(p.version!==undefined)fail('NOT_FOUND','That print job does not exist.',null,404)
 let code:string|null=null
 if(subject!=='handover'){
  do{
   const random=crypto.getRandomValues(new BigUint64Array(1))[0]!
   code=String(random%10_000_000_000_000_000n).padStart(16,'0')
  }while(rows(s,'counterPrint').some(job=>job.code===code))
 }
 return put(s,'counterPrint',{subject,subjectId:source.id,format,code,attempt:1,status:'pending'})
}
