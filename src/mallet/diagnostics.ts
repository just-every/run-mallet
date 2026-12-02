import {onCrew} from './collaboration'
import {assetType} from './asset-types'
import type {Authority} from './auth'
import {bump,event,expectVersion,fail,find,integer,load,put,rows,text,who,type Actor,type Context,type Handler,type Row,type State} from './model'
import {openJob} from './workshop'
export const diagnosisCommands=['diagnosis.record','diagnosis.share','diagnosisLink.create','diagnosisLink.revoke','diagnosis.recallAttach'] as const
export const diagnosisMemberCommands=['diagnosis.record','diagnosis.recallAttach'] as const
export const LINK_DAYS={min:1,max:31,default:7}
const DTC=/^[PBCU][0-3][0-9A-F]{3}$/
const optional=(v:unknown,label:string,max:number)=>text(v,label,max,true)
function list(value:unknown,label:string,max:number):any[] {
 if(value===undefined||value===null)return []
 if(!Array.isArray(value)||value.length>max)fail('INPUT',`${label} must be a list of at most ${max}.`,null,400)
 return value
}
function content(p:any) {
 const dtcs=list(p.dtcs,'Trouble codes',50).map(d=>{const code=text(d?.code,'trouble code',5);if(!DTC.test(code))fail('INPUT','Trouble codes are exact uppercase OBD-II codes such as P0301.',null,400);return {code,description:optional(d.description,'trouble code description',200)}})
 const measurements=list(p.measurements,'Measurements',50).map(m=>{if(typeof m?.value!=='number'||!Number.isFinite(m.value)||Math.abs(m.value)>1e12)fail('INPUT','Each measurement needs a finite value.',null,400);return {name:text(m.name,'measurement name',100),value:m.value,unit:text(m.unit,'measurement unit',30)}})
 return {complaint:text(p.complaint,'complaint',2000),cause:optional(p.cause,'cause',2000),correction:optional(p.correction,'correction',2000),dtcs,measurements,testMethod:optional(p.testMethod,'test method',2000),attachments:list(p.attachments,'Attachments',10),staffNote:optional(p.staffNote,'staff-only note',4000),customerExplanation:optional(p.customerExplanation,'customer explanation',4000)}
}
const manager=(role:string)=>['owner','admin'].includes(role)

export const recallYearMin=1900
export const recallYearMax=()=>new Date().getUTCFullYear()+2
export type RecallSearch={modelYear:number;make:string;model:string}
type RecallCampaign={number:string;component:string;summary:string}
type RecallSource={provider:'NHTSA';url:string;retrievedAt:string}
export type RecallLookup={jobId:string;version:number;search:RecallSearch;source:RecallSource;campaigns:RecallCampaign[]}
const campaignNumber=/^[A-Z0-9]{1,24}$/

export function canReadRecalls(job:Row,actor:Actor) {
 return assetType(job.asset??{})==='vehicle'&&(manager(actor.role)||actor.role==='member'&&onCrew(job,actor.id))
}
function recallJob(c:Context,p:any) {
 const job=find(c.s,'job',p.jobId)
 if(!canReadRecalls(job,c.actor))fail('FORBIDDEN','Vehicle recall lookup is available to the owner, service advisors and this repair’s crew.',null,403)
 return openJob(c,p)
}
function recallSearch(p:any):RecallSearch {
 return {modelYear:integer(p.modelYear,'model year',recallYearMin,recallYearMax()),make:text(p.make,'make',100),model:text(p.model,'model',100)}
}
function recallSourceUrl(search:RecallSearch) {
 const {make,model,modelYear}=search
 return 'https://api.nhtsa.gov/recalls/recallsByVehicle?'+new URLSearchParams({make,model,modelYear:String(modelYear)})
}
function recallSource(url:string):RecallSource {
 return {provider:'NHTSA',url,retrievedAt:new Date().toISOString()}
}
function savedRecall(state:State,jobId:string,url:string,number:string) {
 return rows(state,'recallReference').find(r=>r.jobId===jobId&&r.source.url===url&&r.campaign.number===number)
}
async function fetchRecalls(url:string):Promise<RecallCampaign[]> {
 try {
  const response=await fetch(url,{headers:{accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(8000)})
  if(!response.ok&&response.status!==400)throw Error('NHTSA response status')
  const data=await response.json() as {Count?:unknown;Message?:unknown;results?:unknown}
  if(!Array.isArray(data?.results)||data.Count!==data.results.length)throw Error('NHTSA response format')
  // The feed can use HTTP 400 even for a successful search with zero matches.
  if(data.Count===0){
   if(data.Message!=='Results returned successfully')throw Error('NHTSA did not confirm an empty result')
   return []
  }
  if(!response.ok)throw Error('NHTSA rejected the query')
  const campaigns=new Map<string,RecallCampaign>()
  for(const record of data.results){
   const number=text(record?.NHTSACampaignNumber,'NHTSA campaign number',24).toUpperCase()
   if(!campaignNumber.test(number))throw Error('NHTSA campaign number')
   if(!campaigns.has(number))campaigns.set(number,{number,component:optional(record.Component,'NHTSA component',500),summary:optional(record.Summary,'NHTSA summary',8000)})
  }
  return [...campaigns.values()]
 }catch{
  fail('RECALL_LOOKUP_FAILED','The NHTSA recall lookup failed. Try again in a moment.',null,502)
 }
}
async function currentRecallJob(db:D1Database,actor:Actor,authority:Authority,p:any) {
 const s=await load(db)
 const job=recallJob({s,actor,now:new Date().toISOString()},p)
 if(!await db.prepare(`SELECT 1 AS ok WHERE (${authority.sql})`).bind(...authority.params).first())fail('FORBIDDEN','A current staff session is required.',null,403)
 return {job,s}
}
export async function lookupRecalls(db:D1Database,actor:Actor,authority:Authority,p:any):Promise<RecallLookup> {
 const {job}=await currentRecallJob(db,actor,authority,p)
 const search=recallSearch(p)
 const url=recallSourceUrl(search),campaigns=await fetchRecalls(url)
 const source=recallSource(url)
 await currentRecallJob(db,actor,authority,p)
 return {jobId:job.id,version:job.version,search,source,campaigns}
}
export async function recallReferenceInput(db:D1Database,actor:Actor,authority:Authority,p:any) {
 const number=text(p.campaignNumber,'NHTSA campaign number',24).toUpperCase()
 if(!campaignNumber.test(number))fail('INPUT','Enter a valid NHTSA campaign number.',null,400)
 const {job,s}=await currentRecallJob(db,actor,authority,p)
 const search=recallSearch(p),url=recallSourceUrl(search)
 const selection={jobId:job.id,version:job.version,search,number}
 if(savedRecall(s,job.id,url,number))return selection
 const campaigns=await fetchRecalls(url),source=recallSource(url)
 await currentRecallJob(db,actor,authority,p)
 const campaign=campaigns.find(c=>c.number===number)
 if(!campaign)fail('RECALL_NOT_FOUND','That campaign was not returned by NHTSA for this search. Look up recalls again.',null,404)
 return {...selection,source,campaign}
}

// Diagnostic records append revisions; sharing names one exact revision and only an owner or advisor may share.
export const diagnostics:Handler=(c,command,p)=>{
 if(!(diagnosisCommands as readonly string[]).includes(command))return
 if(c.actor.role==='agent')fail('FORBIDDEN','Diagnostics require a native staff session.',null,403)
 if(command==='diagnosis.recallAttach'){
  const job=recallJob(c,p)
  const existing=savedRecall(c.s,job.id,recallSourceUrl(p.search),p.number)
  if(existing)return existing
  if(!p.campaign)fail('RECALL_NOT_FOUND','This campaign reference is no longer available. Look up recalls again.',null,404)
  const row=put(c.s,'recallReference',{jobId:job.id,search:p.search,source:p.source,campaign:p.campaign,by:who(c),at:c.now})
  event(c,command,job.id,row.id,{campaignNumber:p.campaign.number});return row
 }
 if(command==='diagnosis.record') {
  const job=openJob(c,p)
  if(!manager(c.actor.role)&&!onCrew(job,c.actor.id))fail('FORBIDDEN','Only this repair’s assigned technician, the owner or a service advisor may record diagnostics.',null,403)
  const value=content(p)
  if(value.attachments.some((a:any)=>a?.jobId!==job.id))fail('INPUT','Attach only completed media from this repair.',null,400)
  if(p.diagnosisId===undefined||p.diagnosisId===null||p.diagnosisId==='') {
   const row=put(c.s,'diagnosis',{jobId:job.id,shared:null,revisions:[{n:1,...value,by:who(c),at:c.now}]});event(c,command,job.id,row.id,{revision:1});return row
  }
  const row=find(c.s,'diagnosis',p.diagnosisId);expectVersion(row,p.diagnosisVersion)
  if(row.jobId!==job.id)fail('NOT_FOUND','That diagnosis does not belong to this repair.',null,404)
  const n=row.revisions.length+1,next=bump(c.s,'diagnosis',row,{revisions:[...row.revisions,{n,...value,by:who(c),at:c.now}]});event(c,command,job.id,row.id,{revision:n});return next
 }
 if(!manager(c.actor.role))fail('FORBIDDEN','An owner or service advisor must review customer sharing.',null,403)
 if(command==='diagnosis.share') {
  const row=find(c.s,'diagnosis',p.diagnosisId);expectVersion(row,p.version)
  const shared=p.share===true?{revision:integer(p.revision,'revision',1,row.revisions.length),by:who(c),at:c.now}:null
  if(p.share!==true&&p.share!==false)fail('INPUT','Choose whether to share this diagnosis.',null,400)
  const next=bump(c.s,'diagnosis',row,{shared,shareHistory:[...(row.shareHistory??[]),{revision:shared?.revision??null,by:who(c),at:c.now}]});event(c,command,row.jobId,row.id,{revision:shared?.revision??null});return next
 }
 if(command==='diagnosisLink.create') {
  const job=find(c.s,'job',p.jobId),days=integer(p.days??LINK_DAYS.default,'link lifetime in days',LINK_DAYS.min,LINK_DAYS.max)
  if(days>7&&c.actor.role!=='owner')fail('FORBIDDEN','Only the owner may extend a media link beyond seven days.',null,403)
  if(p.reportId){const report=find(c.s,'inspectionReport',p.reportId);if(report.jobId!==job.id)fail('REPORT_SCOPE','This report belongs to another repair.',null,400)}
  const row=put(c.s,'diagnosisLink',{jobId:job.id,...(p.reportId?{reportId:p.reportId}:{}),createdBy:who(c),createdAt:c.now,expiresAt:new Date(Date.parse(c.now)+days*86_400_000).toISOString(),revokedAt:null,revokedBy:null,sentByMallet:false});event(c,command,job.id,row.id,{expiresAt:row.expiresAt});return row
 }
 const link=find(c.s,'diagnosisLink',p.linkId);expectVersion(link,p.version)
 if(link.revokedAt)fail('LINK_STATE','This link is already revoked.')
 const next=bump(c.s,'diagnosisLink',link,{revokedAt:c.now,revokedBy:who(c)});event(c,command,link.jobId,link.id,{});return next
}
export const sharedDiagnoses=(s:any,jobId:string)=>rows(s,'diagnosis').filter((d:Row)=>d.jobId===jobId&&d.shared).map((d:Row)=>({id:d.id,...d.revisions.find((r:any)=>r.n===d.shared.revision)}))
export const linkActive=(link:Row,now:string)=>!link.revokedAt&&link.expiresAt>now
