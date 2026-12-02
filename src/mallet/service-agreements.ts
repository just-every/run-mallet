import {assetType} from './asset-types'
import {bump,event,expectVersion,fail,find,integer,put,rows,text,who,type Handler,type Row,type State} from './model'

export const agreementCommands=['agreement.enroll','agreement.prepareDraft','agreement.redeemVisit','agreement.cancel']
export const agreementRecordKinds=['serviceAgreement','serviceAgreementDraft','serviceAgreementRedemption']

const currentFleet=(account:Row|undefined)=>account?.kind==='fleet'&&!account.mergedInto&&!account.privacyErasedAt

export function fleetVehicles(s:State,accountId:string){
 return rows(s,'asset').filter(asset=>asset.customerAccountId===accountId&&assetType(asset)==='vehicle'&&!asset.privacyErasedAt)
}

export function agreementDrafts(s:State,agreementId:string){
 return rows(s,'serviceAgreementDraft').filter(draft=>draft.agreementId===agreementId).sort((a,b)=>a.period.localeCompare(b.period))
}

export function nextAgreementPeriod(agreement:Row,drafts:Row[]){
 const last=drafts.at(-1)
 if(!last)return agreement.firstPeriod
 const [year,month]=last.period.split('-').map(Number)
 return month===12?String(year+1)+'-01':year+'-'+String(month+1).padStart(2,'0')
}

export function agreementBillingCurrent(s:State,agreement:Row){
 const account=rows(s,'customerAccount').find(a=>a.id===agreement.accountId)
 const vehicles=new Set(fleetVehicles(s,agreement.accountId).map(asset=>asset.id))
 return currentFleet(account)&&agreement.assetIds.every((id:string)=>vehicles.has(id))
}

export function agreementRedemption(s:State,jobId:string){
 return rows(s,'serviceAgreementRedemption').find(visit=>visit.jobId===jobId)
}

function visitsRemaining(s:State,agreement:Row,assetId:string,period:string){
 const used=rows(s,'serviceAgreementRedemption').filter(visit=>visit.agreementId===agreement.id&&visit.assetId===assetId&&visit.period===period).length
 return Math.max(0,agreement.visitsPerVehicle-used)
}

export function agreementVisitOptions(s:State,job:Row,now:string){
 const accountId=rows(s,'customerBilling').find(billing=>billing.jobId===job.id)?.snapshot?.accountId
 const account=rows(s,'customerAccount').find(a=>a.id===accountId)
 if(!currentFleet(account)||!fleetVehicles(s,accountId).some(asset=>asset.id===job.assetId))return []
 const period=now.slice(0,7)
 return rows(s,'serviceAgreement')
  .filter(agreement=>agreement.accountId===accountId&&agreement.assetIds.includes(job.assetId)&&!agreement.canceledAt)
  .map(agreement=>({agreement,period,remaining:visitsRemaining(s,agreement,job.assetId,period),
   eligible:agreement.firstPeriod<=period&&job.startAt.slice(0,7)===period&&job.startAt.slice(0,10)<=now.slice(0,10)
    &&['booked','working','completed'].includes(job.status)&&!job.invoiceId}))
}

function billingPeriod(value:unknown){
 const period=text(value,'UTC billing month',7)
 if(!/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(period))fail('INPUT','Use a UTC billing month in YYYY-MM format.',null,400)
 return period
}

export const serviceAgreements:Handler=(c,command,p)=>{
 if(!agreementCommands.includes(command))return
 if(c.actor.role!=='owner')fail('FORBIDDEN','Only the current owner manages fleet maintenance agreements.',null,403)
 const {s,now}=c
 if(command==='agreement.enroll'){
  const account=find(s,'customerAccount',p.accountId)
  if(!currentFleet(account))fail('AGREEMENT_FLEET','Choose a current fleet account.')
  if(!Array.isArray(p.assetIds)||p.assetIds.length<1||p.assetIds.length>100)fail('INPUT','Choose 1–100 fleet vehicles.',null,400)
  const assetIds=[...new Set<string>(p.assetIds.map((id:unknown)=>text(id,'vehicle ID')))]
  const available=new Set(fleetVehicles(s,account.id).map(asset=>asset.id))
  if(assetIds.some(id=>!available.has(id)))fail('AGREEMENT_VEHICLE','Enroll only vehicles currently linked to this fleet account.')
  if(rows(s,'serviceAgreement').some(plan=>plan.accountId===account.id&&!plan.canceledAt&&assetIds.some(id=>plan.assetIds.includes(id))))fail('AGREEMENT_OVERLAP','A selected vehicle is already enrolled in an active agreement for this fleet.')
  const firstPeriod=billingPeriod(p.firstPeriod)
  if(firstPeriod<now.slice(0,7))fail('AGREEMENT_PERIOD','Start the agreement in the current UTC month or a later month.')
  const agreement=put(s,'serviceAgreement',{
   accountId:account.id,assetIds,firstPeriod,name:text(p.name,'plan name'),coveredService:text(p.coveredService,'covered service'),
   feeCents:integer(p.feeCents,'monthly fee in USD cents',1),visitsPerVehicle:integer(p.visitsPerVehicle,'visits per vehicle per month',1,100),
   by:who(c),at:now,canceledAt:null
  })
  event(c,command,null,agreement.id,{accountId:account.id})
  return agreement
 }
 const agreement=find(s,'serviceAgreement',p.agreementId)
 if(command==='agreement.cancel'){
  if(agreement.canceledAt)return agreement
  const canceled=bump(s,'serviceAgreement',agreement,{canceledAt:now,canceledBy:who(c)})
  event(c,command,null,agreement.id,{accountId:agreement.accountId})
  return canceled
 }
 const period=billingPeriod(p.period)
 if(command==='agreement.prepareDraft'){
  const drafts=agreementDrafts(s,agreement.id)
  const saved=drafts.find(draft=>draft.period===period)
  if(saved)return saved
  if(agreement.canceledAt)fail('AGREEMENT_CANCELED','This agreement is canceled. Its earlier drafts are available for review.')
  if(!agreementBillingCurrent(s,agreement))fail('AGREEMENT_VEHICLE','Review the fleet account and vehicle enrollment before preparing another draft.')
  if(period!==nextAgreementPeriod(agreement,drafts)||period>now.slice(0,7))fail('AGREEMENT_PERIOD','Prepare the next due UTC month for this agreement.')
  const draft=put(s,'serviceAgreementDraft',{
   agreementId:agreement.id,accountId:agreement.accountId,period,feeCents:agreement.feeCents,status:'draft',by:who(c),at:now
  })
  event(c,command,null,draft.id,{agreementId:agreement.id,period})
  return draft
 }
 const job=find(s,'job',p.jobId)
 const saved=agreementRedemption(s,job.id)
 if(saved){
  if(saved.agreementId===agreement.id&&saved.period===period)return saved
  fail('AGREEMENT_REDEEMED','This repair order already has a covered visit.')
 }
 expectVersion(job,p.version)
 if(agreement.canceledAt)fail('AGREEMENT_CANCELED','This agreement is canceled.')
 const option=agreementVisitOptions(s,job,now).find(({agreement:plan})=>plan.id===agreement.id)
 if(!option)fail('AGREEMENT_VEHICLE','This repair and vehicle must belong to the agreement’s fleet account.')
 if(!option.eligible||period!==option.period)fail('AGREEMENT_PERIOD','Redeem on or after the booked date in the current covered UTC month, before preparing the repair invoice.')
 if(!option.remaining)fail('AGREEMENT_VISITS','This vehicle has used its covered visits for the month.')
 const visit=put(s,'serviceAgreementRedemption',{
  agreementId:agreement.id,accountId:agreement.accountId,jobId:job.id,assetId:job.assetId,period,by:who(c),at:now
 })
 event(c,command,job.id,visit.id,{agreementId:agreement.id,period})
 return visit
}
