import {
 agreementBillingCurrent,agreementDrafts,agreementRedemption,agreementVisitOptions,fleetVehicles,nextAgreementPeriod
} from '../service-agreements'
import {creditAccount} from '../credits'
import type {Row,State} from '../model'
import {box,e,field,form,money,rows,when} from './common'

const receivablesLink=(accountId:string)=>'/app/receivables?'+new URLSearchParams({accountId})+'#service-agreements'

export function serviceAgreementInput(data:FormData,input:any){
 if(input.command!=='agreement.enroll')return
 input.assetIds=data.getAll('assetIds')
 const fee=String(input.feeUsd??'').trim()
 input.feeCents=/^\d+(\.\d{1,2})?$/.test(fee)?Math.round(Number(fee)*100):NaN
 input.visitsPerVehicle=Number(input.visitsPerVehicle)
}

export function serviceAgreementsPanel(s:State,account:Row,now:string){
 const plans=rows(s,'serviceAgreement').filter(plan=>creditAccount(s,plan.accountId)===account.id)
 if(account.kind!=='fleet'&&!plans.length)return ''
 const vehicles=fleetVehicles(s,account.id)
 const enrolled=new Set(plans.filter(plan=>plan.accountId===account.id&&!plan.canceledAt).flatMap(plan=>plan.assetIds))
 const available=vehicles.filter(vehicle=>!enrolled.has(vehicle.id))
 const today=now.slice(0,7)
 const enrollment=account.kind==='fleet'&&!account.privacyErasedAt&&available.length?
  form('agreement.enroll',
   field('Plan name','name','text','','required maxlength="200"')+
   field('Covered service','coveredService','text','','required maxlength="200"')+
   field('Fixed monthly fee (USD)','feeUsd','number','','required min="0.01" max="10000000" step="0.01"')+
   field('Covered visits per vehicle per month','visitsPerVehicle','number',1,'required min="1" max="100" step="1"')+
   field('First billing month (UTC)','firstPeriod','month',today,'required min="'+e(today)+'"')+
   '<fieldset><legend>Covered vehicles</legend>'+available.map(vehicle=>
    `<label><input type="checkbox" name="assetIds" value="${e(vehicle.id)}"> ${e(vehicle.label)} · ${e(vehicle.identifier)}</label>`).join('')+'</fieldset>',
   'Enroll vehicles',{accountId:account.id}):
  account.kind==='fleet'&&!account.privacyErasedAt?'<p>Link an unenrolled vehicle in Customer accounts to start another plan.</p>':''
 const history=plans.map(plan=>{
  const drafts=agreementDrafts(s,plan.id),next=nextAgreementPeriod(plan,drafts)
  const originalAccount=plan.accountId===account.id?undefined:rows(s,'customerAccount').find(a=>a.id===plan.accountId)
  const active=plan.canceledAt?'<p>Canceled '+when(plan.canceledAt)+'.</p>':
   (agreementBillingCurrent(s,plan)?
    (next<=today?form('agreement.prepareDraft',`<p>Next billing month ${e(next)} (UTC)</p>`,'Prepare billing draft',{agreementId:plan.id,period:next}):
     `<p>Next billing month ${e(next)} (UTC)</p>`):
    '<p>Review the fleet account and vehicle enrollment before preparing another draft.</p>')+
    form('agreement.cancel','<p>Cancellation takes effect immediately and preserves earlier drafts and visits.</p>','Cancel agreement',{agreementId:plan.id})
  const covered=plan.assetIds.map((id:string)=>{
   const vehicle=vehicles.find(v=>v.id===id)
   return vehicle?`${e(vehicle.label)} · ${e(vehicle.identifier)}`:'Vehicle no longer linked to this fleet'
  }).join(', ')
  return `<article><h3>${e(plan.name)}</h3>${originalAccount?`<p>Originally enrolled under ${e(originalAccount.name)}.</p>`:''}<p>${money(plan.feeCents)} USD per month · ${e(plan.visitsPerVehicle)} covered per vehicle per month · starts ${e(plan.firstPeriod)} (UTC)</p>
   <p>${e(plan.coveredService)} · ${covered}</p>
   ${drafts.length?'<h4>Billing drafts for review</h4><ul>'+drafts.map(draft=>`<li>${e(draft.period)} (UTC) · ${money(draft.feeCents)} USD · Draft</li>`).join('')+'</ul>':''}
   ${active}</article>`
 }).join('')
 return box('Fleet maintenance agreements','<p>Fixed fees are held for billing review. The visit allowance resets each UTC month.</p>'+history+enrollment,{id:'service-agreements'})
}

export function serviceAgreementVisitPanel(s:State,job:Row){
 const saved=agreementRedemption(s,job.id)
 const instructions='<p>Use the repair estimate to price covered work at $0 and record customer authorization. Extra work needs its own authorization.</p>'
 if(saved){
  const plan=rows(s,'serviceAgreement').find(plan=>plan.id===saved.agreementId)
  return box('Fleet maintenance visit',`<p>Covered visit redeemed for ${e(saved.period)} (UTC) · ${e(plan?.coveredService)}</p>
   <p><a href="${e(receivablesLink(saved.accountId))}">${e(plan?.name??'Fleet maintenance agreement')}</a></p>`+instructions)
 }
 const options=agreementVisitOptions(s,job,new Date().toISOString())
 if(!options.length)return ''
 const content=options.map(({agreement,period,remaining,eligible})=>{
  const details=`<p><a href="${e(receivablesLink(agreement.accountId))}">${e(agreement.name)}</a> · ${e(agreement.coveredService)} · ${e(remaining)} available for this vehicle in ${e(period)} (UTC)</p>`
  if(!eligible)return details+'<p>Redeem on or after the booked date in the current covered month, before preparing the repair invoice.</p>'
  if(!remaining)return details
  return form('agreement.redeemVisit',details,'Redeem covered visit',{agreementId:agreement.id,jobId:job.id,version:job.version,period})
 }).join('')
 return box('Fleet maintenance visit',content+instructions)
}
