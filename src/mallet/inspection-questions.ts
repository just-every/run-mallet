import {linkActive} from './diagnostics'
import {bump,event,expectVersion,fail,find,put,rows,text,who,type Context,type Row,type State} from './model'

export type InspectionAnswer = {kind:'quote'|'finding';entryId:string}
export type InspectionQuestion = Row & {
 jobId:string;reportId:string;linkId:string;question:string;askedAt:string;
 draft:InspectionAnswer|null;reason:'discount'|'safety'|'dispute'|'scope'|'other'|null;
 reply:{answer:InspectionAnswer|null;message:string|null;approvedAt:string;approvedBy:{name:string}}|null;
}

const normalize=(value:string)=>value.toLowerCase().trim().replace(/\s+/g,' ').replace(/[?.!]+$/,'')

function prepareAnswer(report:Row,question:string):Pick<InspectionQuestion,'draft'|'reason'> {
 const query=normalize(question)
 if(/\b(discount|cheaper|coupon|waive|deal|lower.{0,20}price|price match)\b/.test(query))return {draft:null,reason:'discount'}
 if(/\b(safe|safety|unsafe|dangerous|keep driving|still drive|can i drive)\b/.test(query))return {draft:null,reason:'safety'}
 if(/\b(dispute|wrong|overcharg\w*|complain\w*|incorrect)\b/.test(query))return {draft:null,reason:'dispute'}
 if(/\b(add|also|instead|remove|include|skip|scope)\b/.test(query))return {draft:null,reason:'scope'}

 // Match narrow factual questions. Anything mixed or ambiguous stays with the advisor.
 const price=query.match(/^(?:how much (?:is|are) (.+)|(?:how much|what) (?:does|will|would) (.+) cost|what(?: is|'s) the (?:price|cost)(?: (?:of|for) (.+))?)$/)
 const finding=query.match(/^(?:what(?: is|'s) the (?:finding|measurement)(?: (?:on|for) (.+))?|what did you (?:find|measure))$/)
 if(!price&&!finding)return {draft:null,reason:'other'}
 const subject=(price?.[1]??price?.[2]??price?.[3]??finding?.[1]??'').replace(/^the /,'')
 // A report can contain just one selected line of a much larger estimate.
 if(price&&['this','it','this repair','repair','quote','estimate','whole repair','entire repair'].includes(subject))return {draft:null,reason:'other'}
 const entries=report.entries.filter((entry:any)=>{
  if(!subject||normalize(entry.label)===subject)return true
  return price&&entry.proposal.lines.length===1&&normalize(entry.proposal.lines[0].description)===subject
 })
 if(entries.length===1)return {draft:{kind:price?'quote':'finding',entryId:entries[0].id},reason:null}
 return {draft:null,reason:'other'}
}

export function inspectionMessage(value:unknown,label:string){
 const message=text(value,label,2000)
 if(/\/inspection\/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/.test(message))
  fail('INPUT','Remove the private inspection link from your message.',null,400)
 return message
}

export function inspectionQuestions(state:State,scope:{jobId:string;reportId?:string;linkId?:string}):InspectionQuestion[] {
 return (rows(state,'inspectionReportQuestion') as InspectionQuestion[]).filter(q=>q.jobId===scope.jobId&&(!scope.reportId||q.reportId===scope.reportId)&&(!scope.linkId||q.linkId===scope.linkId)).sort((a,b)=>a.askedAt.localeCompare(b.askedAt)||a.id.localeCompare(b.id))
}

export function inspectionQuestion(c:Context,command:string,p:any) {
 const asking=command==='inspectionReport.ask'
 if(asking?c.actor.role!=='customer':!['owner','admin'].includes(c.actor.role))fail('FORBIDDEN','This action requires the customer link or a service advisor.',null,403)
 const row=asking?null:find(c.s,'inspectionReportQuestion',p.questionId) as InspectionQuestion
 const link=find(c.s,'diagnosisLink',row?.linkId??p.linkId)
 const job=find(c.s,'job',link.jobId),asset=find(c.s,'asset',job.assetId)
 if(!link.reportId||!linkActive(link,c.now)||asset.privacyErasedAt)fail('NOT_FOUND','This inspection conversation is unavailable.',null,404)
 const report=find(c.s,'inspectionReport',link.reportId)
 if(report.jobId!==job.id||(row&&(row.jobId!==p.jobId||row.jobId!==job.id||row.reportId!==report.id)))fail('NOT_FOUND','This inspection conversation is unavailable.',null,404)
 if(!row){
  const question=inspectionMessage(p.question,'Question')
  const saved=put(c.s,'inspectionReportQuestion',{jobId:job.id,reportId:report.id,linkId:link.id,question,askedAt:c.now,...prepareAnswer(report,question),reply:null})
  event(c,command,job.id,saved.id,{reportId:report.id,reason:saved.reason})
  return saved
 }
 expectVersion(row,p.version)
 if(row.reply)fail('QUESTION_REPLIED','A reply was already approved for this question.')
 const answer=p.useAdvisorReply===true?null:row.draft
 const reply={answer,message:answer?null:inspectionMessage(p.message,'Advisor reply'),approvedAt:c.now,approvedBy:who(c)}
 const saved=bump(c.s,'inspectionReportQuestion',row,{reply})
 event(c,command,job.id,row.id,{reportId:report.id})
 return saved
}
