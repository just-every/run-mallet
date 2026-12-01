import {coverageOwnership} from './coverage-follow-up'
import {serviceRecipient,serviceReminderStop,serviceTrigger} from './mileage'
import {expectVersion,fail,find,rows,text,who,type Context,type Row,type State} from './model'
import {instant} from './workshop'

export const SERVICE_PERMISSION='I request one email about this due service for my vehicle, with a link to book an appointment.'
export const SERVICE_WORDING_VERSION='service-reminder-v1'
export const SERVICE_CAPTURE_CHANNELS=['customer-email','telephone','in-person','signed-writing']
export const SERVICE_SUBJECT='Your service reminder'
export const serviceMessage=(name:string,label:string)=>`${name} is due for ${label}.\nBook a service visit:`
export const serviceBookingOpen=(s:State)=>rows(s,'bookingService').some(r=>r.active)
export const serviceSchedule=(s:State,intervalId:string)=>rows(s,'outreach').find(r=>r.kind==='service'&&r.subjectId===intervalId)

export function serviceApproval(c:Context,p:any) {
 const rule=find(c.s,'serviceInterval',p.subjectId),asset=find(c.s,'asset',rule.assetId)
 expectVersion(rule,p.version)
 expectVersion(asset,p.assetVersion)
 const stop=serviceReminderStop(c.s,rule,asset)
 if(stop)fail('OUTREACH_STOP',stop)
 const trigger=serviceTrigger(c.s,rule,c.now)
 if(!trigger.timeDue&&!trigger.distanceDue)fail('OUTREACH_NOT_DUE','Neither the due date nor the observed reading threshold has been reached.')
 if(serviceSchedule(c.s,rule.id))fail('OUTREACH_ACTIVE','This service interval already has an email approval.')
 if(!serviceBookingOpen(c.s))fail('SERVICE_BOOKING','Publish a public booking service before approving a reminder.')
 const to=serviceRecipient(asset)
 if(!to||to!==p.to)fail('OUTREACH_CONSENT','Confirm permission for the current customer email.',null,422)
 if(p.consentWordingVersion!==SERVICE_WORDING_VERSION||!SERVICE_CAPTURE_CHANNELS.includes(p.captureChannel))fail('OUTREACH_CONSENT','Record how the customer gave permission for the displayed wording.',null,422)
 const consentedAt=instant(p.consentedAt,'customer permission time')
 if(consentedAt>c.now)fail('OUTREACH_CONSENT','Customer permission cannot be recorded in the future.',null,422)
 const bookingUrl=text(p.bookingUrl,'public booking URL',500),instructions=serviceMessage(rule.name,asset.label)
 const permission={
  purpose:'service-reminder',channel:'email',intervalId:rule.id,intervalVersion:rule.version,assetId:asset.id,
  customerName:asset.customerName,accountId:asset.customerAccountId??null,to,
  wording:SERVICE_PERMISSION,wordingVersion:SERVICE_WORDING_VERSION,
  consentedAt,customerTime:p.consentedAt.trim(),captureChannel:p.captureChannel,
  reference:text(p.consentReference,'customer permission source reference',200),
  evidence:text(p.consentEvidence,'customer email consent evidence',2000),recordedAt:c.now,recordedBy:who(c)
 }
 return {
  subjectId:rule.id,intervalVersion:rule.version,assetId:asset.id,assetLabel:asset.label,jobId:rule.jobId,
  ownership:coverageOwnership(c.s,asset),to,permission,
  trigger:{timeDue:trigger.timeDue,distanceDue:trigger.distanceDue,readingId:trigger.distanceDue?trigger.latest?.id:null},
  templateVersion:'service-booking-email-v1',subject:SERVICE_SUBJECT,instructions,bookingUrl,
  content:instructions+' '+bookingUrl,
  consentEvidence:permission.evidence
 }
}

export function serviceApprovalStop(s:State,r:Row,now:string):string {
 const rule=rows(s,'serviceInterval').find(x=>x.id===r.subjectId),asset=rows(s,'asset').find(x=>x.id===r.assetId)
 if(!rule||!asset||rule.assetId!==asset.id)return 'Service interval or vehicle unavailable'
 const stop=serviceReminderStop(s,rule,asset)
 if(stop)return stop
 if(rule.version!==r.intervalVersion||r.ownership!==coverageOwnership(s,asset)||serviceRecipient(asset)!==r.to||asset.label!==r.assetLabel)return 'Service interval, vehicle or recipient changed'
 if(!serviceBookingOpen(s))return 'Online booking is unavailable'
 const {timeDue,distanceDue}=serviceTrigger(s,rule,now)
 return (r.trigger.timeDue&&timeDue)||(r.trigger.distanceDue&&distanceDue)?'':'Service is no longer due'
}
