import {box,e,field,form,hidden,money,rows,when,area} from './common'
import {human,type Actor} from '../auth'
import {linkState,reviewedDecisionEstimate} from '../approval-links'
import {linkActive} from '../diagnostics'
import {inspectionQuestions,type InspectionAnswer,type InspectionQuestion} from '../inspection-questions'
import type {Row,State} from '../model'
export function reportFormInput(data:FormData,input:any){
 if(input.command==='inspectionReport.send'){input.consent=data.get('consent')==='yes';input.collectDecision=data.get('collectDecision')==='yes';input.days=Number(input.days);return}
 if(input.command==='inspectionReport.approveReply'){input.useAdvisorReply=data.get('useAdvisorReply')==='yes';return}
 if(input.command!=='inspectionReport.review')return
 input.entries=[]
 for(const [name,value]of data){if(!name.startsWith('include:'))continue
  const id=name.slice(8),source=JSON.parse(String(value)),proposal=JSON.parse(String(data.get('proposal:'+id)??'{}'))
  input.entries.push({...source,...proposal,lineIds:data.getAll('line:'+id).map(String),mediaIds:data.getAll('media:'+id).map(String),explanation:String(data.get('explanation:'+id)??'')})
 }
}
const downstreamLabels:Record<string,string>={accepted:'Provider processing; delivery not confirmed',deferred:'Delivery deferred',delivered:'Provider confirmed delivery',bounced:'Email bounced',failed:'Delivery failed',rejected:'Delivery suppressed or rejected',complained:'Recipient complaint recorded'}
const deliveryState=(d:any)=>d.status==='accepted'?'Handed to the mail provider; delivery not confirmed':d.status==='development'?'Development outbox; not sent':d.status==='rate_limited'?'Provider rate limited; not sent; no automatic retry':d.status
const collectDecisionOption='<label><input type="checkbox" name="collectDecision" value="yes"> Let the customer approve or decline each reviewed line and sign</label><p>Use the repair’s customer email. Signing is available for up to seven days.</p>'
const measurement=(m:any)=>m?`${e(m.name)}: ${e(m.value)} ${e(m.unit)}`:'No measurement recorded'
export function inspectionReportPanel(s:any,job:any,actor:Actor,media:any[]){
 if(!human(actor))return ''
 const proposals=rows(s,'estimate').filter(x=>x.jobId===job.id&&['approved','sent','authorised','declined'].includes(x.status)),quote=proposals.at(-1),revision=quote?.revisions.at(-1)
 const results=rows(s,'inspection').filter(i=>i.jobId===job.id).flatMap(i=>i.template.snapshot.items.flatMap((item:any)=>{const r=[...i.results].reverse().find((r:any)=>r.itemId===item.id);return r?[{i,r}]:[]}))
 const choices=results.map(({i,r}:any)=>{const id=r.id,source={inspectionId:i.id,inspectionVersion:i.version,resultId:r.id};return `<fieldset><legend>${e(r.item.label)} · ${e(r.outcome)}</legend><p>${measurement(r.measurement)} · ${e(r.by.name)} · ${when(r.at)}</p><label><input type="checkbox" name="include:${e(id)}" value="${e(JSON.stringify(source))}"> Include this finding</label>${area('Advisor-reviewed explanation for '+r.item.label,'explanation:'+id)}${quote?hidden('proposal:'+id,JSON.stringify({estimateId:quote.id,estimateVersion:quote.version,revision:revision.n}))+`<p>Exact lines from estimate revision ${revision.n}:</p>`+revision.lines.map((line:any)=>`<label><input type="checkbox" name="line:${e(id)}" value="${e(line.id)}"> ${e(line.description)}</label>`).join(''):'<p>Approve a proposed estimate before creating a report.</p>'}<fieldset><legend>Explicitly reviewed prepared media for ${e(r.item.label)}</legend>${media.filter(m=>m.variant==='shared').map(m=>`<label><input type="checkbox" name="media:${e(id)}" value="${e(m.id)}"> ${e(m.label)}</label>`).join('')||'<p>No prepared shared media yet. Originals cannot be shared here.</p>'}</fieldset></fieldset>`}).join('')
 const reports=rows(s,'inspectionReport').filter(r=>r.jobId===job.id).map(r=>`<article><h3>${e(r.title)}</h3><p>Reviewed by ${e(r.reviewedBy.name)} · ${when(r.reviewedAt)}. Immutable snapshot; subsequent findings and estimate edits do not change this report.</p>${r.entries.map((x:any)=>`<p>${e(x.label)} · ${e(x.urgency)} · ${measurement(x.measurement)} · ${e(x.explanation)} · ${x.media.length} prepared media · estimate revision ${x.proposal.revision}</p>`).join('')}${form('inspectionReport.send',field('Customer email','to','email','','required')+field('Customer permission evidence','consentEvidence','text','','required maxlength="2000"')+'<label><input type="checkbox" name="consent" value="yes" required> I verified the recipient and explicit customer permission for this inspection email.</label>'+(reviewedDecisionEstimate(s,r)?collectDecisionOption:'')+field('Link lifetime in days','days','number',7,'min="1" max="31" required'),'Email reviewed report',{jobId:job.id,reportId:r.id,operationId:crypto.randomUUID()})}${rows(s,'inspectionReportDelivery').filter(d=>d.reportId===r.id).map(d=>`<p>Email: ${e(d.to)} · ${e(deliveryState(d))} · ${when(d.claimedAt)}.${d.downstream?' '+e(downstreamLabels[d.downstream.status]??d.downstream.status)+' · '+when(d.downstream.at)+'.':''} ${rows(s,'diagnosisLinkView').filter(v=>v.reportId===r.id).length} report views; views never authorize work.${rows(s,'diagnosisLinkView').filter(v=>v.reportId===r.id).length?' Last viewed '+when(rows(s,'diagnosisLinkView').filter(v=>v.reportId===r.id).map(v=>v.at).sort().at(-1))+'.':''}</p>`).join('')}${rows(s,'diagnosisLink').filter(l=>l.reportId===r.id&&!l.revokedAt).map(l=>form('diagnosisLink.revoke','','Revoke report link',{jobId:job.id,linkId:l.id,version:l.version})).join('')}</article>`).join('')
 return box('Reviewed customer inspection reports',`<p>Review findings, explanations, prepared media and proposed lines. To offer signing, review every line of one current estimate. Viewing the report never approves work.</p>${results.length&&quote?form('inspectionReport.review',field('Report title','title','text','Your inspection report','required')+choices,'Save reviewed report',{jobId:job.id,version:job.version}):'<p>Record inspection results and approve an estimate first.</p>'}${reports}`,{id:'inspection-reports'})
}
const proposalLines=(lines:any[])=>`<ul>${lines.map(line=>`<li>${e(line.description)} · quantity ${e(line.quantity)} · unit price ${money(line.unitCents)}${line.unitDiscountCents?' · per-unit discount '+money(line.unitDiscountCents):''}${line.subtotalCents===undefined?'':' · subtotal '+money(line.subtotalCents)}${line.salesTaxCents===undefined?'':' · sales tax '+money(line.salesTaxCents)}${line.totalCents===undefined?'':' · line total '+money(line.totalCents)}</li>`).join('')}</ul>`
const message=(value:string)=>e(value).replaceAll('\n','<br>')

function citedAnswer(report:Row,answer:InspectionAnswer,base?:string){
 const entry=report.entries.find((item:any)=>item.id===answer.entryId)
 if(!entry)return ''
 const finding='Shared finding · '+entry.label,quote='Shared estimate revision '+entry.proposal.revision+' · '+entry.label
 if(answer.kind==='finding')return `<p>${base?`<a href="${e(base)}#finding-${e(entry.id)}">${e(finding)}</a>`:e(finding)}</p><p>${measurement(entry.measurement)}</p><p>${e(entry.explanation)}</p>`
 return `<p>${base?`<a href="${e(base)}/proposal/${e(entry.id)}">${e(quote)}</a>`:e(quote)}</p><p>Prices for the lines shared with this finding.</p>${proposalLines(entry.proposal.lines)}`
}

function customerQuestions(report:Row,base:string,questions:InspectionQuestion[]){
 const transcript=questions.map(q=>`<article><h3>Your question · ${when(q.askedAt)}</h3><p>${message(q.question)}</p>${q.reply?`<p><strong>${q.reply.answer?'Mallet draft approved by your advisor':'Reply from your advisor'}</strong> · ${when(q.reply.approvedAt)}</p>${q.reply.answer?citedAnswer(report,q.reply.answer,base):`<p>${message(q.reply.message??'')}</p>`}`:'<p>Waiting for your advisor to reply.</p>'}</article>`).join('')
 return box('Questions for your advisor',`${transcript}<p>Return to this private link to read replies. Messages don’t authorize work.</p><form method="post" action="${e(base)}/questions">${area('Your question','question','','required maxlength="2000"')}<button>Send question</button></form>`,{id:'inspection-questions'})
}

const advisorReasons={discount:'Discount request',safety:'Safety question',dispute:'Dispute',scope:'Change to repair scope',other:'Question needs advisor review'}
export function inspectionQuestionPanel(state:State,job:Row,actor:Actor,liveLinks:ReadonlySet<string>|undefined){
 if(!human(actor))return ''
 const questions=inspectionQuestions(state,{jobId:job.id})
 if(!questions.length)return ''
 const now=new Date().toISOString()
 const reports=rows(state,'inspectionReport').filter(r=>r.jobId===job.id),links=rows(state,'diagnosisLink').filter(l=>l.jobId===job.id)
 const transcript=questions.map(q=>{
  const report=reports.find(r=>r.id===q.reportId),link=links.find(l=>l.id===q.linkId)
  if(!report||!link)return ''
  const inputs={jobId:job.id,questionId:q.id,version:q.version}
  const reply=q.reply?`<p>Approved by ${e(q.reply.approvedBy.name)} · ${when(q.reply.approvedAt)}</p>${q.reply.answer?citedAnswer(report,q.reply.answer):`<p>${message(q.reply.message??'')}</p>`}`:''
  const advisorReply=form('inspectionReport.approveReply',area('Reply to the customer','message','','required maxlength="2000"'),'Approve and publish reply',{...inputs,useAdvisorReply:'yes'})
  const review=q.draft?`<p><strong>Mallet draft awaiting approval</strong></p>${citedAnswer(report,q.draft)}${form('inspectionReport.approveReply','','Approve and publish draft',inputs)}<details><summary>Write your own reply</summary>${advisorReply}</details>`:
    `<p><strong>Needs advisor · ${e(advisorReasons[q.reason??'other'])}</strong></p>${advisorReply}`
  const active=liveLinks?.has(link.id)&&linkActive(link,now)
  return `<article><h3>${e(report.title)} · ${when(q.askedAt)}</h3><p>${message(q.question)}</p>${reply||(active?review:'<p>This customer link is closed.</p>')}</article>`
 }).join('')
 return box('Customer inspection questions',transcript,{id:'inspection-questions'})
}

type DecisionState=ReturnType<typeof linkState>|undefined
function decisionNavigation(base:string,decision:DecisionState){
 if(!decision)return ''
 if(decision==='unavailable')return '<p>Signing is unavailable for this estimate. Ask the shop for a current link.</p>'
 return `<p><a href="${e(base)}/decision">${decision==='decided'?'View signed decision':'Review estimate and sign decisions'}</a></p>`
}

export function customerInspectionReport(report:Row,link:Row,base:string,questions:InspectionQuestion[]|null,decision:DecisionState){
 return `<div class="narrow">${box(report.vehicle+' · '+report.repair,`<p>Your advisor reviewed these findings. Viewing this report does not approve or decline any work. Advisor reviewed ${when(report.reviewedAt)}; later observations require a new report. Expires ${when(link.expiresAt)}.</p>${questions?'<p><a href="#inspection-questions">Ask a question or read replies</a></p>':''}`)}${report.entries.map((entry:any)=>box(entry.label,`<p><strong>Urgency: ${e(entry.urgency)}</strong></p><p>${measurement(entry.measurement)}</p><p>Technician evidence: recorded ${when(entry.technician.at)}</p><p>${e(entry.explanation)}</p>${entry.media.map((m:any)=>m.mime.startsWith('video/')?`<video controls playsinline preload="metadata" class="inspection-report-media" aria-label="Inspection video for ${e(entry.label)}" src="${e(base)}/media/${e(m.id)}"></video>`:`<img class="inspection-report-media" alt="Reviewed inspection evidence for ${e(entry.label)}" src="${e(base)}/media/${e(m.id)}">`).join('')}<p><a href="${e(base)}/proposal/${e(entry.id)}">Open proposed repair: ${e(entry.label)}</a></p>`,{id:'finding-'+entry.id})).join('')}${decisionNavigation(base,decision)}${questions?customerQuestions(report,base,questions):''}</div>`
}
export function proposalPage(s:any,entry:any,base:string,decision?:DecisionState){
 const estimate=rows(s,'estimate').find(e=>e.id===entry.proposal.estimateId),current=estimate?.revisions.at(-1)?.n===entry.proposal.revision
 return `<div class="narrow">${box('Proposed repair: '+entry.label,`<p>Exact estimate revision ${entry.proposal.revision}. ${current?'This is the reviewed proposal.':'Historical proposal: a newer revision exists. Ask the shop for the current proposal.'} Reading does not approve or decline work.</p>${proposalLines(entry.proposal.lines)}${decisionNavigation(base,decision)}<p><a href="${e(base)}">Back to inspection report</a></p>`)}</div>`
}
