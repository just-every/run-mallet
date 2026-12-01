import {createHash} from 'node:crypto'
import {bump, choice, event, expectVersion, fail, find, integer, put, rows, text, who, type Handler, type State, type Row} from './model'
import {instant} from './workshop'
import {coverageOwnership} from './coverage-follow-up'
import {requiresReturnReading} from './asset-types'

export function readings(s:State,assetId:string) {
 return activeReadings(rows(s,'reading').filter(r=>r.assetId===assetId))
}
export function activeReadings(all:Row[]) {
 const replaced=new Set(all.map(r=>r.corrects).filter(Boolean))
 return all.filter(r=>!replaced.has(r.id)).sort((a,b)=>a.observedAt.localeCompare(b.observedAt)||a.at.localeCompare(b.at)||a.id.localeCompare(b.id))
}
export function serviceTrigger(s:State,rule:Row,now:string,active=readings(s,rule.assetId)) {
 const latest=active.findLast(r=>r.unit===rule.unit&&r.observedAt<=now)??null
 return {latest,distanceDue:rule.dueValue!=null&&latest?latest.value>=rule.dueValue:null,timeDue:!!rule.dueDate&&now.slice(0,10)>=rule.dueDate}
}
export function serviceDue(s:State,assetId:string,now:string) {
 const active=readings(s,assetId)
 return rows(s,'serviceInterval').filter(r=>r.assetId===assetId).map(rule=>({...rule,...serviceTrigger(s,rule,now,active)} as Row & ReturnType<typeof serviceTrigger>))
}
export const serviceRecipient=(asset:Row)=>String(asset.customerEmail??'').trim().toLowerCase()
export const soldAsset=(asset:Row)=>Boolean(asset.coverageTransfers?.length)
function serviceOptOutCheck(s:State) {
 const accounts=new Set<string>(),addresses=new Set(rows(s,'chaseOptOut').filter(r=>!r.liftedAt).map(r=>r.email))
 const mergedInto=new Map(rows(s,'customerAccount').filter(r=>r.mergedInto).map(r=>[r.id,r.mergedInto]))
 for(const asset of rows(s,'asset'))for(const withdrawal of asset.serviceOptOuts??[]){
  if(withdrawal.accountId)accounts.add(mergedInto.get(withdrawal.accountId)??withdrawal.accountId)
  else addresses.add(withdrawal.to)
 }
 return (asset:Row)=>accounts.has(asset.customerAccountId)||addresses.has(serviceRecipient(asset))
}
export const serviceOptedOut=(s:State,asset:Row)=>serviceOptOutCheck(s)(asset)
const serviceCustomer=(asset:Row)=>asset.customerAccountId??String(asset.customerName??'').trim().toLowerCase()
const legacyVehicleCustomer=(asset:Row)=>createHash('sha256').update(JSON.stringify([asset.customerAccountId??null,asset.customerName,serviceRecipient(asset)])).digest('hex')
export function serviceReminderStopCheck(s:State) {
 const optedOut=serviceOptOutCheck(s)
 const erasedAccounts=new Set(rows(s,'retentionReceipt').filter(r=>r.action==='customer.erase').map(r=>r.customerId))
 return (rule:Row,asset:Row|undefined):string=>{
  if(rule.completion)return 'Service completed'
  if(!asset||asset.privacyErasedAt||erasedAccounts.has(asset.customerAccountId))return 'Customer record unavailable or erased'
  if(soldAsset(asset))return 'Vehicle sold or returned'
  if(rule.serviceCustomer!==undefined&&rule.serviceCustomer!==serviceCustomer(asset))return 'Vehicle ownership or customer changed'
  if(rule.vehicleCustomer&&rule.vehicleCustomer!==legacyVehicleCustomer(asset))return 'Vehicle ownership or customer changed'
  if(rule.ownership&&rule.ownership!==coverageOwnership(s,asset))return 'Vehicle ownership or customer changed'
  return optedOut(asset)?'Customer opted out of service reminders':''
 }
}
export const serviceReminderStop=(s:State,rule:Row,asset:Row|undefined)=>serviceReminderStopCheck(s)(rule,asset)
export const mileage:Handler=(c,command,p)=>{
 if(command==='serviceInterval.optOut'){
  if(c.actor.role!=='owner')fail('FORBIDDEN','Only the owner records service reminder opt-outs.',null,403)
  const asset=find(c.s,'asset',p.assetId);expectVersion(asset,p.version)
  const to=serviceRecipient(asset)
  if(!to||serviceOptedOut(c.s,asset))fail('OUTREACH_STOP','A current address without a recorded opt-out is required.')
  const withdrawal={to,accountId:asset.customerAccountId??null,evidence:text(p.evidence,'how the customer opted out',2000),at:c.now,by:who(c)}
  bump(c.s,'asset',asset,{serviceOptOuts:[...(asset.serviceOptOuts??[]),withdrawal]})
  event(c,command,null,asset.id,{assetId:asset.id});return withdrawal
 }
 if(!['reading.record','serviceInterval.save','serviceInterval.complete'].includes(command))return
 const job=find(c.s,'job',p.jobId);expectVersion(job,p.version)
 if(command==='serviceInterval.complete'){
  const rule=find(c.s,'serviceInterval',p.intervalId);expectVersion(rule,p.itemVersion)
  if(rule.assetId!==job.assetId||!job.completedAt||job.completedAt<rule.at||rule.completion)fail('SERVICE_COMPLETION','Choose this vehicle’s completed repair from this service interval or later.')
  const completion={jobId:job.id,completedAt:job.completedAt,by:who(c),at:c.now}
  const row=bump(c.s,'serviceInterval',rule,{completion})
  event(c,command,job.id,rule.id,completion);return row
 }
 if(command==='serviceInterval.save') {
  const asset=find(c.s,'asset',job.assetId)
  if(!requiresReturnReading(asset)||asset.privacyErasedAt||soldAsset(asset))fail('SERVICE_ASSET','Use an active vehicle or equipment record.')
  const unit=choice(p.unit??'miles',['miles','km','hours'],'units'),dueDate=text(p.dueDate,'due date',10,true)||null
  const dueValue=p.dueValue==null||p.dueValue===''?null:integer(p.dueValue,'due reading',0,100_000_000)
  if(dueDate&&(!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)||!Number.isFinite(Date.parse(dueDate+'T00:00:00Z'))||new Date(dueDate).toISOString().slice(0,10)!==dueDate))fail('INPUT','Use a valid due date.',null,400)
  if(dueDate===null&&dueValue===null)fail('INPUT','Enter a due date, a due reading, or both.',null,400)
  const row=put(c.s,'serviceInterval',{assetId:job.assetId,jobId:job.id,name:text(p.name,'service name'),unit,dueValue,dueDate,serviceCustomer:serviceCustomer(asset),by:who(c),at:c.now})
  event(c,command,job.id,row.id,row);return row
 }
 const unit=choice(p.unit??'miles',['miles','km','hours'],'units'),stage=choice(p.stage,['intake','out'],'reading stage'),value=integer(p.value,'reading',0,100_000_000),observedAt=instant(p.observedAt,'observation date')
 if(observedAt>c.now)fail('INPUT','An observation cannot be in the future.',null,400)
 let corrects=null,reason=''
 if(p.corrects){const original=find(c.s,'reading',p.corrects);if(original.jobId!==job.id||original.stage!==stage||original.unit!==unit)fail('INPUT','Correct a reading from this visit, stage and unit.',null,400);if(!readings(c.s,job.assetId).some(r=>r.id===original.id))fail('READING_REPLACED','That reading already has a correction.');corrects=original.id;reason=text(p.reason,'correction reason',2000)}
 else if(readings(c.s,job.assetId).some(r=>r.jobId===job.id&&r.stage===stage&&r.unit===unit))fail('READING_EXISTS','Correct the existing visit reading with a reason.')
 const active=readings(c.s,job.assetId).filter(r=>r.id!==corrects&&r.unit===unit),regression=active.some(r=>r.observedAt<observedAt&&r.value>value||r.observedAt>observedAt&&r.value<value)
 const row=put(c.s,'reading',{assetId:job.assetId,jobId:job.id,unit,stage,value,observedAt,corrects,reason,regression,by:who(c),at:c.now})
 bump(c.s,'job',job,{readingUpdatedAt:c.now});event(c,command,job.id,row.id,row);return row
}
