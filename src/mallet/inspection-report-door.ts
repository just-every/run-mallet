import {e} from './ui/common'
import type {Bindings} from '../auth.server'
import {HttpError,originGuard,type Actor,type Authority} from './auth'
import {execute,fail,load,MalletError,rows,text,type Row,type State} from './model'
import {uploadScope} from './media/storage'
import type {ChunkRow,UploadRow} from './media/types'
import {streamMedia} from './media/http'
import {byteURL,authorizedBytes} from './media/scoped-bytes'
import {createLink} from './diagnosis-links'
import {approvalDecisionResponse} from './approval-door'
import {inspectionDecisionExpiry,linkState} from './approval-links'
import {operatorMail} from '../mail.server.mjs'
import {page} from './ui/shell'
import {customerInspectionReport,proposalPage} from './ui/inspection-reports'
import {inspectionQuestions} from './inspection-questions'
import {textBody} from './request-body'
export async function inspectionReportInput(db:D1Database,actor:Actor,authority:Authority,raw:any){
 if(!['owner','admin'].includes(actor.role))fail('FORBIDDEN','Owner/admin review required.',null,403)
 if(!Array.isArray(raw.entries)||raw.entries.length>30)fail('INPUT','Review at most 30 findings.',null,400)
 const guards:string[]=[],params:any[]=[],entries=[]
 for(const entry of raw.entries){
  if(!Array.isArray(entry.mediaIds)||entry.mediaIds.length>10)fail('INPUT','Choose at most 10 prepared media files per finding.',null,400)
  const media=[]
  for(const id of new Set(entry.mediaIds)){
   const {row}=await uploadScope(db,actor,authority,String(id))
   if(row.job_id!==raw.jobId||row.variant!=='shared'||!row.complete)fail('REPORT_MEDIA','Review only completed shared variants on this repair; originals stay private.',null,400)
   media.push({id:row.id,mime:row.mime,sha256:row.sha256,size:row.size,capturedAt:row.captured_at})
   guards.push("EXISTS(SELECT 1 FROM mallet_media_uploads WHERE id=? AND job_id=? AND variant='shared' AND complete=1 AND sha256=?)");params.push(row.id,raw.jobId,row.sha256)
  }
  entries.push({...entry,media})
 }
 return {input:{...raw,entries},authority:{sql:`(${authority.sql})${guards.length?' AND '+guards.join(' AND '):''}`,params:[...authority.params,...params]}}
}
export async function sendInspectionReport(env:Bindings,actor:Actor,authority:Authority,input:any){
 const mail=operatorMail(env);if(!mail)fail('REPORT_MAIL','Configure the shop mail sender before sending this report.')
 const claim=await execute(env.DB,actor as any,'inspectionReport.claim',input,authority)
 const link=await createLink(env.DB,actor,authority,{jobId:claim.jobId,days:input.days??7,reportId:claim.reportId},env.AUTH_ORIGIN)
 const report=rows(await load(env.DB),'inspectionReport').find(r=>r.id===claim.reportId)!
 const signing=claim.collectDecision?` If signing is still available, you can sign your line-by-line choices from the report until ${inspectionDecisionExpiry(link)} (UTC). Anyone holding this link can make those choices.`:''
 const text=`Mallet · ${report.title}\n${report.vehicle} · ${report.repair}\nYour advisor reviewed this private inspection report.\n${link.url}\nLink expires ${link.expiresAt}. Anyone holding it can read this report, prepared evidence and questions; keep it private.${signing} Open the report to ask a question or check for a reply. Viewing or asking does not approve or decline work.`
 let outcome:any
 try{outcome=await mail.send({deliveryId:claim.id,from:String(env.MAIL_FROM??''),to:[claim.to],subject:'Your reviewed inspection report',text,html:'<p>'+e(text).replaceAll('\n','<br>')+'</p><p><a href="'+e(link.url)+'">Open your reviewed inspection report</a></p>',headers:{}})}catch{outcome={status:'uncertain',provider:'mail'}}
 const delivery=await execute(env.DB,actor as any,'inspectionReport.outcome',{deliveryId:claim.id,version:claim.version,linkId:link.id,status:outcome.status==='rejected'?'failed':outcome.status,provider:outcome.provider??'mail',providerMessageId:outcome.providerMessageId??null},authority)
 return {...delivery,url:link.url}
}
export async function liveInspectionLinkIds(db:D1Database,jobId:string){
 const result=await db.prepare('SELECT id FROM mallet_customer_links WHERE job_id=?').bind(jobId).all<{id:string}>()
 return new Set(result.results.map(link=>link.id))
}

export async function approveInspectionReply(db:D1Database,actor:Actor,authority:Authority,input:any){
 if(!['owner','admin'].includes(actor.role))fail('FORBIDDEN','Service advisor review required.',null,403)
 const jobId=text(input.jobId,'jobId'),questionId=text(input.questionId,'questionId')
 const hasLocalLink=`EXISTS(SELECT 1 FROM mallet_records q JOIN mallet_customer_links l
   ON l.id=json_extract(q.value,'$.linkId') AND l.job_id=json_extract(q.value,'$.jobId')
   WHERE q.kind='inspectionReportQuestion' AND q.id=? AND l.job_id=?)`
 if(!await db.prepare('SELECT 1 WHERE '+hasLocalLink).bind(questionId,jobId).first())
  fail('NOT_FOUND','This inspection conversation has no active customer link.',null,404)
 return execute(db,actor,'inspectionReport.approveReply',input,{sql:`(${authority.sql}) AND ${hasLocalLink}`,params:[...authority.params,questionId,jobId]})
}

const privateHeaders={'cache-control':'private, no-store','referrer-policy':'no-referrer','x-robots-tag':'noindex, nofollow'}

async function submitQuestion(request:Request,env:Bindings,link:Row,hash:string,base:string){
 try{
  originGuard(request,env)
  if(!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('content-type')??''))throw new HttpError(415,'form_required','Use the inspection report form.')
  const raw=await textBody(request,24_000).catch(error=>{
   if(error instanceof TypeError)throw new HttpError(400,'invalid_form')
   throw error
  })
  const question=new URLSearchParams(raw).get('question')
  if(question?.includes(base.slice('/inspection/'.length)))fail('INPUT','Remove the private inspection link from your message.',null,400)
  const authority={sql:`EXISTS(SELECT 1 FROM mallet_customer_links l JOIN mallet_records r ON r.kind='diagnosisLink' AND r.id=l.id
    WHERE l.id=? AND l.token_hash=? AND l.job_id=? AND json_extract(r.value,'$.reportId')=?
      AND json_extract(r.value,'$.revokedAt') IS NULL AND json_extract(r.value,'$.expiresAt')>?)`,params:[link.id,hash,link.jobId,link.reportId,new Date().toISOString()]}
  await execute(env.DB,{id:link.id,name:'Customer inspection link',role:'customer'},'inspectionReport.ask',{linkId:link.id,question},authority)
  return new Response(null,{status:303,headers:{...privateHeaders,location:base+'#inspection-questions'}})
 }catch(error){
  if(error instanceof HttpError&&error.status===403)return new Response('Not available',{status:403,headers:privateHeaders})
  if(!(error instanceof MalletError||error instanceof HttpError))throw error
  const status=error.status
  const message=error instanceof MalletError?error.message:status===413?'The question is too long.':'Use the inspection report form.'
  const result=await page('Question could not be saved',`<section class="card"><p>${e(message)}</p><p><a href="${e(base)}#inspection-questions">Return to inspection report</a></p></section>`,undefined,status)
  for(const [name,value] of Object.entries(privateHeaders))result.headers.set(name,value)
  return result
 }
}

export async function reportLinkView(request:Request,env:Bindings,s:State,link:Row,hash:string,base:string,suffix:string):Promise<Response>{
 const report=rows(s,'inspectionReport').find(r=>r.id===link.reportId&&r.jobId===link.jobId)
 if(!report)return new Response('Not available',{status:404})
 const job=rows(s,'job').find(j=>j.id===link.jobId)
 const canAsk=!!job&&rows(s,'asset').some(a=>a.id===job.assetId&&!a.privacyErasedAt)
 if(suffix==='/questions'&&request.method==='POST')return canAsk?submitQuestion(request,env,link,hash,base):new Response('Not available',{status:404,headers:privateHeaders})
 const approval=rows(s,'approvalLink').find(row=>row.inspectionLinkId===link.id&&row.jobId===report.jobId)
 if(suffix==='/decision')return approval?approvalDecisionResponse(request,env,s,approval,{path:base,vehicle:report.vehicle,repair:report.repair}):new Response('Not available',{status:404,headers:privateHeaders})
 const mediaMatch=suffix.match(/^\/media\/([^/]+)$/)
 if(mediaMatch){
  const selected=report.entries.flatMap((entry:any)=>entry.media).find((m:any)=>m.id===mediaMatch[1]);if(!selected)return new Response('Not available',{status:404})
  const url=new URL(request.url)
  if(!url.search)return new Response(null,{status:303,headers:{location:await byteURL(env,base,link,selected),'cache-control':'private, no-store','referrer-policy':'no-referrer'}})
  if(!await authorizedBytes(env,url,link,selected))return new Response('Not available',{status:404,headers:{'cache-control':'no-store'}})
  const guard="EXISTS(SELECT 1 FROM mallet_records WHERE kind='diagnosisLink' AND id=? AND json_extract(value,'$.revokedAt') IS NULL AND json_extract(value,'$.expiresAt')>?) AND EXISTS(SELECT 1 FROM mallet_media_uploads WHERE id=? AND job_id=? AND variant='shared' AND complete=1 AND sha256=?)"
  const checked=async(sql:string,params:any[])=>{if(!await authorizedBytes(env,url,link,selected))throw Error('expired');const result=await env.DB.batch([env.DB.prepare('INSERT INTO mallet_assert(ok) SELECT CASE WHEN ('+guard+') THEN 1 ELSE 0 END').bind(link.id,new Date().toISOString(),selected.id,link.jobId,selected.sha256),env.DB.prepare(sql).bind(...params),env.DB.prepare('DELETE FROM mallet_assert')]);return result[1].results}
  try{const uploads=await checked('SELECT * FROM mallet_media_uploads WHERE id=?',[selected.id]),row=uploads[0] as unknown as UploadRow
   return await streamMedia(request,row,async(first,last)=>(await checked('SELECT ordinal,sha256,byte_length,base64 FROM mallet_media_chunks WHERE upload_id=? AND ordinal>=? AND ordinal<=? ORDER BY ordinal LIMIT 12',[selected.id,first,last])) as unknown as ChunkRow[])
  }catch{return new Response('Not available',{status:404,headers:{'cache-control':'no-store'}})}
 }
 const proposal=suffix.match(/^\/proposal\/([^/]+)$/)
 if(suffix&&!proposal)return new Response('Not available',{status:404})
 const entry=proposal&&report.entries.find((x:any)=>x.id===proposal[1]);if(proposal&&!entry)return new Response('Not available',{status:404})
 if(!suffix&&request.method==='GET'){
  const id=crypto.randomUUID();await env.DB.prepare('INSERT INTO mallet_records(kind,id,revision,value) VALUES(?,?,?,?)').bind('diagnosisLinkView',id,1,JSON.stringify({id,version:1,linkId:link.id,reportId:report.id,jobId:link.jobId,at:new Date().toISOString()})).run()
 }
 const questions=!proposal&&canAsk?inspectionQuestions(s,{jobId:link.jobId,reportId:report.id,linkId:link.id}):null
 const decision=approval?linkState(s,approval,new Date().toISOString()):undefined
 const response=await page(proposal?'Proposed repair':report.title,proposal?proposalPage(s,entry,base,decision):customerInspectionReport(report,link,base,questions,decision))
 response.headers.set('content-security-policy',(response.headers.get('content-security-policy')??'')+"; media-src 'self'")
 for(const [name,value] of Object.entries(privateHeaders))response.headers.set(name,value)
 // Native form POSTs need a same-origin Origin header. The policy never sends the link path.
 if(questions)response.headers.set('referrer-policy','strict-origin')
 return response
}
