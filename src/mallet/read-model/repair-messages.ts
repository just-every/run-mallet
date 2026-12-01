import {rows,type Row,type State} from '../model'
import {declinedOutreachSubject,repairOutreachMessages} from '../outreach'
import {noticeLabels,noticeSubject} from '../status-notices'

export function repairMessages(state:State,jobId:string,query:string){
 const consents=new Map(rows(state,'statusConsent').map(r=>[r.id,r]))
 const status=rows(state,'statusNotice').filter(r=>r.jobId===jobId).map(r=>entry(r,'repair-status',noticeLabels[r.kind],noticeSubject(r.kind),consents.get(r.consentId),consents.get(r.withdrawalConsentId)))
 const declinedConsents=new Map(rows(state,'declinedConsent').map(r=>[r.id,r]))
 const outreach=repairOutreachMessages(state,jobId).map(r=>entry(r,'declined-work','Declined-work follow-up',declinedOutreachSubject,r.consentSnapshot,declinedConsents.get(r.withdrawalConsentId??r.consentId)))
 const term=query.trim().toLowerCase()
 return [...status,...outreach].filter(m=>[
  m.label,m.to,m.subject,m.content,m.templateVersion,m.status,m.provider,m.providerReference,m.stopReason,m.outcomeReason,m.withdrawal?.reason,
 ].some(value=>typeof value==='string'&&value.toLowerCase().includes(term)))
 .sort((a,b)=>b.approvedAt.localeCompare(a.approvedAt)||a.id.localeCompare(b.id))
}

function entry(r:Row,purpose:string,label:string,subject:string,consent?:Row,withdrawn?:Row){
 const withdrawal=withdrawn??consent
 return {
  id:r.id,version:r.version,jobId:r.jobId,purpose,label,channel:'email',to:r.to,subject:r.subject??subject,content:r.content,
  templateVersion:r.templateVersion??null,template:r.template??null,sendMode:r.sendMode??'scheduled',
  approvedBy:r.by,approvedAt:r.at,sourceId:r.sourceId??r.estimateId??null,
  sourceRevisions:purpose==='repair-status'?{repair:r.jobVersion,asset:r.assetVersion,basis:r.basis}:{estimate:r.quoteVersion,declinedItem:r.itemVersion,availability:r.availabilityVersion},
  permission:consent?{id:consent.id,version:r.consentVersion,wording:consent.wording,wordingVersion:consent.wordingVersion,
   captureChannel:consent.captureChannel,consentedTime:consent.consentedTime,consentedAt:consent.consentedAt,evidence:consent.sourceEvidence,recordedBy:consent.by,recordedAt:consent.at}:null,
  withdrawal:withdrawal?.withdrawnAt?{at:withdrawal.withdrawnAt,by:withdrawal.withdrawal?.by,reason:withdrawal.withdrawal?.reason??withdrawal.withdrawal?.evidence}:null,
  dueAt:r.dueAt,policy:{timeZone:r.timeZone,allowedStart:r.allowedStart,allowedEnd:r.allowedEnd,expiresAt:r.expiresAt,
   reference:r.policy??null,pickupDueAt:r.pickupDueAt??null,pickupPolicy:r.pickupPolicy??null},
  status:r.status,claimedAt:r.claimedAt??null,outcomeAt:r.outcomeAt??null,provider:r.provider??null,providerReference:r.providerReference??null,
  outcomeReason:r.outcomeReason??null,stoppedAt:r.stoppedAt??null,stoppedBy:r.stoppedBy??null,stopReason:r.stopReason??null,
  resolution:r.resolution??null,uncollectedTaskId:r.uncollectedTaskId??null,pickupClosed:r.pickupClosed??false,
 }
}
