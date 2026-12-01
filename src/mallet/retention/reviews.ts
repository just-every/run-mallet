import {rows,type State} from '../model'
import {write,type CustomerScope} from './store'
import type {Sql} from '../media/types'

// Consent retains the customer at capture; a vehicle transfer must not move that
// customer's private capabilities into the new owner's erasure scope alone.
function declinedConsentIds(scope:CustomerScope,state:State){
 return new Set(rows(state,'declinedConsent').filter(r=>scope.assetIds.has(r.assetId)||scope.accountIds.has(r.customer?.accountId)).map(r=>r.id))
}

/** Withdrawal of local capabilities happens for every erasure request, including held data. */
export function revokeReviewAccess(scope:CustomerScope,state:State,at:string,by:any):{recordChanges:number;queries:Sql[]}{
 const ids=JSON.stringify([...scope.jobIds])
 const consentIds=declinedConsentIds(scope,state)
 const consents=JSON.stringify([...consentIds]),appointmentIds=JSON.stringify(rows(state,'appointment').filter(r=>consentIds.has(r.declinedConsentId)).map(r=>r.id))
 const outreachIds=JSON.stringify(rows(state,'outreach').filter(r=>r.kind==='declined'&&(scope.assetIds.has(r.assetId)||consentIds.has(r.consentId))).map(r=>r.id))
 const serviceSchedules=rows(state,'outreach').filter(r=>r.kind==='service'&&(scope.assetIds.has(r.assetId)||scope.accountIds.has(r.permission?.accountId)))
 // Financial outreach follows the retained payer, even after a vehicle transfer.
 const invoiceIds=new Set([...rows(state,'invoice').filter(r=>scope.accountIds.has(r.billing?.accountId)).map(r=>r.id),...rows(state,'arInvoice').filter(r=>scope.accountIds.has(r.accountId)).map(r=>r.invoiceId)])
 const changed=[
  ...rows(state,'balanceReviewPlan').filter(r=>invoiceIds.has(r.invoiceId)&&!r.stoppedAt).map(r=>write('balanceReviewPlan',{...r,version:r.version+1,stoppedAt:at,stoppedBy:by,stopReason:'Customer erasure request suppresses balance review planning'})),
  ...rows(state,'outreach').filter(r=>r.kind==='balance'&&invoiceIds.has(r.subjectId)&&r.status==='pending'&&!r.erasureSuppressedAt).map(r=>write('outreach',{...r,version:r.version+1,status:'stopped',stoppedAt:at,stoppedBy:by,stopReason:'Customer erasure request suppresses balance reminders',erasureSuppressedAt:at})),
  ...rows(state,'appointment').filter(r=>consentIds.has(r.declinedConsentId)&&!r.outreachSuppressedAt).map(r=>write('appointment',{...r,version:r.version+1,outreachSuppressedAt:at,outreachSuppressedBy:by})),
  ...rows(state,'declinedConsent').filter(r=>consentIds.has(r.id)&&!r.erasureSuppressedAt).map(r=>write('declinedConsent',{...r,version:r.version+1,erasureSuppressedAt:at,erasureSuppressedBy:by})),
  ...rows(state,'outreach').filter(r=>r.kind==='declined'&&(scope.assetIds.has(r.assetId)||consentIds.has(r.consentId))&&r.status==='pending').map(r=>write('outreach',{...r,version:r.version+1,status:'stopped',stoppedAt:at,stoppedBy:by,stopReason:'Customer erasure request suppresses declined-work outreach'})),
  ...rows(state,'statusNotice').filter(r=>scope.jobIds.has(r.jobId)&&['pending','claimed'].includes(r.status)&&!r.stoppedAt).map(r=>write('statusNotice',{...r,version:r.version+1,status:r.status==='pending'?'stopped':r.status,stoppedAt:at,stoppedBy:by,stopReason:'Customer erasure request suppresses repair-status email'})),
  ...serviceSchedules.filter(r=>r.status==='pending').map(r=>write('outreach',{...r,version:r.version+1,status:'stopped',stoppedAt:at,stoppedBy:by,stopReason:'Customer erasure request suppresses service reminders'})),
 ]
 return {recordChanges:changed.length,queries:[
  ...changed,
  {sql:"DELETE FROM mallet_outreach_authority WHERE outreach_id IN (SELECT id FROM mallet_records WHERE kind='outreach' AND json_extract(value,'$.kind')='balance' AND json_extract(value,'$.subjectId') IN (SELECT value FROM json_each(?)))",params:[JSON.stringify([...invoiceIds])]},
  {sql:"DELETE FROM mallet_outreach_authority WHERE outreach_id IN (SELECT id FROM mallet_records WHERE kind='outreach' AND json_extract(value,'$.kind')='appointment' AND json_extract(value,'$.subjectId') IN (SELECT value FROM json_each(?)))",params:[appointmentIds]},
  {sql:'DELETE FROM mallet_booking_reminder_tokens WHERE appointment_id IN (SELECT value FROM json_each(?))',params:[appointmentIds]},
  {sql:'DELETE FROM mallet_booking_tokens WHERE appointment_id IN (SELECT value FROM json_each(?))',params:[appointmentIds]},
  {sql:'DELETE FROM mallet_declined_mileage_links WHERE asset_id IN (SELECT value FROM json_each(?)) OR account_id IN (SELECT value FROM json_each(?))',params:[JSON.stringify([...scope.assetIds]),JSON.stringify([...scope.accountIds])]},
  {sql:'DELETE FROM mallet_declined_withdrawal_tokens WHERE consent_id IN (SELECT value FROM json_each(?))',params:[consents]},
  {sql:'DELETE FROM mallet_outreach_authority WHERE outreach_id IN (SELECT value FROM json_each(?))',params:[outreachIds]},
  {sql:'DELETE FROM mallet_outreach_authority WHERE outreach_id IN (SELECT value FROM json_each(?))',params:[JSON.stringify(serviceSchedules.map(r=>r.id))]},
  {sql:"DELETE FROM mallet_status_authority WHERE consent_id IN (SELECT id FROM mallet_records WHERE kind='statusConsent' AND json_extract(value,'$.jobId') IN (SELECT value FROM json_each(?)))",params:[ids]},
  {sql:'DELETE FROM mallet_review_tokens WHERE job_id IN (SELECT value FROM json_each(?))',params:[ids]},
  {sql:"DELETE FROM mallet_review_authority WHERE consent_id IN (SELECT id FROM mallet_records WHERE kind='reviewConsent' AND json_extract(value,'$.jobId') IN (SELECT value FROM json_each(?)))",params:[ids]}
 ]}
}
export function eraseReviewFeedback(state:State,scope:CustomerScope,at:string):Sql[]{
 const consentIds=declinedConsentIds(scope,state)
 return [...rows(state,'appointment').filter(r=>consentIds.has(r.declinedConsentId)&&!r.privacyErasedAt).map(r=>write('appointment',{...r,version:r.version+1,name:'Erased customer',email:'',privacyErasedAt:at})),...rows(state,'reviewRequest').filter(r=>scope.jobIds.has(r.jobId)&&r.response&&!r.response.erasedAt).map(r=>write('reviewRequest',{...r,version:r.version+1,response:{at:r.response.at,by:r.response.by,erasedAt:at}}))]
}
