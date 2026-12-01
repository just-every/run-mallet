import {creditAccount} from './credits'
import {invoiceBalance} from './payments'
import {event,expectVersion,fail,find,integer,put,rows,text,who,type Context,type Handler,type State,type Row} from './model'
export const latestLedger=(s:State,kind:string,predicate:(row:Row)=>boolean)=>rows(s,kind).filter(predicate).sort((a,b)=>(a.stateVersion??0)-(b.stateVersion??0)||a.id.localeCompare(b.id)).at(-1)
export const receivableCommands=['ar.terms','ar.invoice','ar.dispute','ar.promise','ar.remind','ar.reminderClaim','ar.reminderOutcome','ar.issueFleetStatement']
export function utcDate(value:unknown){const v=text(value,'UTC date',10);if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)fail('INPUT','Use a valid UTC calendar date.',null,400);return v}
/** Read retained custody evidence without inferring physical off-road time. */
function recordedCustody(s:State,job:Row,invoice:Row){
 const label='Recorded custody evidence; not verified off-road downtime.'
 const result=(status:'recorded'|'open'|'unknown',reason:string,intake:Row|null=null,handover:Row|null=null,comparison:Row|null=null)=>({
  status,reason,label,from:intake?.capturedAt??null,to:handover?.at??null,
  durationMs:intake&&handover?Date.parse(handover.at)-Date.parse(intake.capturedAt):null,
  intake:intake?{id:intake.id,revision:intake.version,sequence:intake.n,observedAt:intake.capturedAt,recordedAt:intake.at}:null,
  comparison:comparison?{id:comparison.id,revision:comparison.version,recordedAt:comparison.at}:null,
  handover:handover?{id:handover.id,revision:handover.version,recordedAt:handover.at}:null,
  invoice:{id:invoice.id,revision:invoice.revision,number:invoice.number,chargeCents:invoice.totals.totalCents}
 })
 const instant=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))
 const signed=(r:Row)=>!!r?.signature?.name&&!!r.signature.consent&&instant(r.signature.at)
 const validIntake=(r:Row)=>r?.jobId===job.id&&r.assetId===job.assetId&&r.phase==='before'&&signed(r)&&instant(r.capturedAt)&&instant(r.at)&&Date.parse(r.capturedAt)<=Date.parse(r.at)
 const handovers=rows(s,'handover').filter(r=>r.jobId===job.id)
 if(handovers.length>1)return result('unknown','Conflicting handover sources for this visit.')
 if(!handovers.length){
  const intakes=rows(s,'intake').filter(r=>r.jobId===job.id&&r.phase==='before')
  if(intakes.length>1)return result('unknown','Multiple before-condition sources; no documented handover selects one.')
  if(!intakes.length||!validIntake(intakes[0]))return result('unknown','No usable signed before-condition source for this visit.')
  return result('open','No documented handover endpoint; elapsed custody is unknown.',intakes[0])
 }
 const handover=handovers[0],comparison=handover.comparison,source=comparison?.source
 const retained=rows(s,'intake').find(r=>r.id===source?.id)
 if(handover.assetId!==job.assetId||handover.invoiceId!==invoice.id||handover.invoice?.id!==invoice.id||handover.invoice.revision!==invoice.revision||handover.invoice.totals?.totalCents!==invoice.totals.totalCents||!instant(handover.at))return result('unknown','Handover and frozen invoice sources do not agree.')
 if(!validIntake(source)||comparison?.jobId!==job.id||comparison.assetId!==job.assetId||comparison.intakeId!==source.id||!signed(comparison)||!instant(comparison.at)||!retained||retained.jobId!==job.id||retained.version!==source.version||retained.capturedAt!==source.capturedAt||retained.at!==source.at)return result('unknown','Missing or conflicting same-visit signed intake source in the documented handover.')
 if(Date.parse(source.at)>Date.parse(comparison.at)||Date.parse(comparison.at)>Date.parse(handover.at))return result('unknown','Custody source times conflict; elapsed custody is unknown.')
 return result('recorded','Signed before-condition observation to staff-recorded handover.',source,handover,comparison)
}
function repairEvidence(s:State,job:Row,invoice:Row){
 return {downtime:{from:job.startAt as string,to:(job.completedAt??null) as string|null,label:'Booked start to recorded completion; actual off-road time is not verified.'},recordedCustody:recordedCustody(s,job,invoice)}
}
export function accountStatement(s:State,accountId:string,asOf:string){
 const account=find(s,'customerAccount',accountId);if(account.mergedInto)fail('AR_ACCOUNT','Review the surviving account explicitly.')
 const invoices=rows(s,'invoice').filter(i=>['approved','exported'].includes(i.status)&&creditAccount(s,i.billing?.accountId)===account.id).map(i=>{
  const terms=rows(s,'arInvoice').find(r=>r.invoiceId===i.id),balance=invoiceBalance(s,i),dispute=latestLedger(s,'arDispute',r=>r.invoiceId===i.id),promise=latestLedger(s,'arPromise',r=>r.invoiceId===i.id),job=find(s,'job',i.jobId)
  const overdueDays=terms?Math.max(0,Math.floor((Date.parse(asOf)-Date.parse(terms.dueOn))/86400000)):null
  const bucket=overdueDays===null?'No terms':overdueDays===0?'Current':overdueDays<=30?'1–30':overdueDays<=60?'31–60':overdueDays<=90?'61–90':'91+'
  return {invoiceId:i.id,number:i.number,jobId:i.jobId,assetId:job.assetId,vehicle:job.asset.label,terms,balance,dispute,promise,overdueDays,bucket,chaseEligible:!!terms&&overdueDays!==null&&balance.outstandingCents>0&&dispute?.status!=='open'&&(!promise||promise.promisedOn<asOf),recordedCostCents:i.totals.totalCents,...repairEvidence(s,job,i)}
 })
 const ageing=Object.fromEntries(['Current','1–30','31–60','61–90','91+','No terms'].map(b=>[b,invoices.filter(i=>i.bucket===b).reduce((n,i)=>n+i.balance.outstandingCents,0)]))
 return {accountId:account.id,accountName:account.name,asOf,currency:'USD',invoices,ageing,outstandingCents:invoices.reduce((n,i)=>n+i.balance.outstandingCents,0),basis:'Current ledger balances aged at the selected UTC date; this is not a historical balance snapshot. Recorded checks reduce balances without claiming clearance. Returned checks reopen the original balance and use its existing due date. Promises due today suppress chasing through today. A statement read sends no reminder. An owner may explicitly send a consented balance reminder before or after its due date; no overdue claim is inferred.'}
}
type StatementAmounts={invoicedCents:number;creditedCents:number;paidCents:number;excessAppliedCents:number;outstandingCents:number}
type StatementRepair=StatementAmounts&ReturnType<typeof repairEvidence>&{
 invoiceId:string;invoiceRevision:number;number:string;jobId:string;assignmentId:string;dueOn:string;po:string
}
type StatementVehicle={assetId:string;vehicle:string;identifier?:string;repairs:StatementRepair[];totals:StatementAmounts}
export type FleetStatement={
 id:string;version:number;accountId:string;accountName:string;issuedAt:string;issuedOn:string;currency:'USD';
 vehicles:StatementVehicle[];totals:StatementAmounts;reference:string;by:ReturnType<typeof who>
}
function sumAmounts(items:StatementAmounts[]):StatementAmounts {
 return items.reduce((sum,item)=>({
  invoicedCents:sum.invoicedCents+item.invoicedCents,
  creditedCents:sum.creditedCents+item.creditedCents,
  paidCents:sum.paidCents+item.paidCents,
  excessAppliedCents:sum.excessAppliedCents+item.excessAppliedCents,
  outstandingCents:sum.outstandingCents+item.outstandingCents,
 }),{invoicedCents:0,creditedCents:0,paidCents:0,excessAppliedCents:0,outstandingCents:0})
}
export const fleetStatements=(s:State,accountId:string)=>(rows(s,'arFleetStatement') as FleetStatement[])
 .filter(r=>r.accountId===accountId).sort((a,b)=>b.issuedAt.localeCompare(a.issuedAt)||b.id.localeCompare(a.id))
export const fleetStatement=(s:State,id:string)=>find(s,'arFleetStatement',id) as FleetStatement
export function fleetTermInvoices(s:State,accountId:string){
 const assignments=new Map(rows(s,'arInvoice').filter(r=>r.accountId===accountId).map(r=>[r.invoiceId,r]))
 return rows(s,'invoice').flatMap(invoice=>{
  const terms=assignments.get(invoice.id)
  if(!terms||!['approved','exported'].includes(invoice.status)||
     terms.invoiceRevision!==invoice.revision||terms.invoiceTotalCents!==invoice.totals.totalCents||
     creditAccount(s,invoice.billing?.accountId)!==accountId)return []
  return [{invoice,terms}]
 })
}

function issueFleetStatement(c:Context,p:any){
 const account=find(c.s,'customerAccount',p.accountId),reference=text(p.reference,'statement issue reference')
 const prior=rows(c.s,'arFleetStatement').find(r=>r.accountId===account.id&&r.reference===reference)
 if(prior)return prior
 expectVersion(account,p.version)
 if(account.kind!=='fleet'||account.mergedInto)fail('FLEET_STATEMENT','Select a current fleet account.')

 const vehicles=new Map<string,StatementVehicle>()
 const termInvoices=fleetTermInvoices(c.s,account.id).sort((a,b)=>b.invoice.number.localeCompare(a.invoice.number)||a.invoice.id.localeCompare(b.invoice.id))
 for(const {invoice,terms} of termInvoices){
  const job=find(c.s,'job',invoice.jobId),balance=invoiceBalance(c.s,invoice)
  const repair:StatementRepair={
   invoiceId:invoice.id,invoiceRevision:invoice.revision,number:invoice.number,jobId:job.id,
   assignmentId:terms.id,dueOn:terms.dueOn,po:terms.po,
   invoicedCents:balance.totalCents,creditedCents:balance.creditedCents,paidCents:balance.paidCents,
   // Open balances are floored at zero. Keep any excess visible so a pending refund still ties out.
   excessAppliedCents:Math.max(0,balance.paidCents-balance.adjustedTotalCents),outstandingCents:balance.outstandingCents,
   ...repairEvidence(c.s,job,invoice),
  }
  const vehicle=vehicles.get(job.assetId)
  if(vehicle)vehicle.repairs.push(repair)
  else vehicles.set(job.assetId,{assetId:job.assetId,vehicle:invoice.customer.label,identifier:invoice.customer.identifier,repairs:[repair],totals:sumAmounts([])})
 }
 if(!vehicles.size)fail('FLEET_STATEMENT','Assign terms to an approved invoice for this fleet before issuing a statement.')
 const vehicleRows=[...vehicles.values()].sort((a,b)=>a.vehicle.localeCompare(b.vehicle)||a.assetId.localeCompare(b.assetId))
 for(const vehicle of vehicleRows){
  vehicle.repairs.sort((a,b)=>a.number.localeCompare(b.number)||a.invoiceId.localeCompare(b.invoiceId))
  vehicle.totals=sumAmounts(vehicle.repairs)
 }
 const row=put(c.s,'arFleetStatement',{
  accountId:account.id,accountName:account.name,issuedAt:c.now,issuedOn:c.now.slice(0,10),currency:'USD',
  vehicles:vehicleRows,totals:sumAmounts(vehicleRows.map(v=>v.totals)),reference,by:who(c),
 })
 event(c,'ar.issueFleetStatement',null,row.id,{})
 return row
}
export const receivables:Handler=(c,command,p)=>{
 if(!receivableCommands.includes(command)||command==='ar.remind')return
 if(command==='ar.reminderOutcome'){
  if(c.actor.role!=='system')fail('FORBIDDEN','Only the mail outcome recorder can finish a reminder.',null,403)
  const reminder=find(c.s,'arReminder',p.reminderId);expectVersion(reminder,p.version)
  if(reminder.status!=='unconfirmed')fail('AR_REMINDER','Retain the original outcome; never retry a claimed reminder.')
  if(!['accepted','development','failed','uncertain'].includes(p.status))fail('INPUT','Unknown mail outcome.',null,400)
  const result={...reminder,version:reminder.version+1,status:p.status,provider:text(p.provider,'mail provider'),providerMessageId:p.providerMessageId??null,outcomeAt:c.now}
  rows(c.s,'arReminder')[rows(c.s,'arReminder').findIndex(r=>r.id===reminder.id)]=result;event(c,command,reminder.jobId,reminder.id,{status:result.status});return result
 }
 if(c.actor.role!=='owner')fail('FORBIDDEN','Only the current owner manages commercial receivables.',null,403)
 if(command==='ar.issueFleetStatement')return issueFleetStatement(c,p)
 const evidence=text(p.evidence,'explicit account instruction and owner review evidence',2000)
 if(command==='ar.reminderClaim'){
  const {invoice,accountId,terms,item,contact}=balanceReminderReview(c.s,c.actor,p,c.now)
  const reference=text(p.reference,'unique reminder reference'),consentEvidence=text(p.consentEvidence,'explicit email consent evidence',2000)
  if(rows(c.s,'arReminder').some(r=>r.reference===reference))fail('AR_REMINDER','This reference has already been claimed; inspect its outcome, never resend automatically.')
  const content=balanceReminderContent(invoice,item)
  const row=put(c.s,'arReminder',{accountId,invoiceId:invoice.id,invoiceRevision:invoice.revision,jobId:invoice.jobId,assignmentId:item.terms!.id,termsId:terms.id,contactId:contact.id,contactVersion:contact.version,to:contact.email,outstandingCents:item.balance.outstandingCents,dueOn:item.terms!.dueOn,reference,consentEvidence,evidence,content,status:'unconfirmed',by:who(c),at:c.now})
  event(c,command,invoice.jobId,row.id,{});return row
 }
 if(command==='ar.terms'){
  const account=find(c.s,'customerAccount',p.accountId);expectVersion(account,p.version)
  if(account.mergedInto||!['business','fleet'].includes(account.kind))fail('AR_ACCOUNT','Approve terms only for an explicitly reviewed current commercial account.')
  if(typeof p.active!=='boolean')fail('INPUT','Declare whether these terms are active.',null,400)
  if(p.consent!==true)fail('AR_CONSENT','Record explicit account consent to these terms.')
  const row=put(c.s,'arTerms',{stateVersion:c.s.version,accountId:account.id,accountVersion:account.version,days:integer(p.days,'net days',1,365),limitCents:integer(p.limitCents,'credit limit USD cents',1),active:p.active===true,evidence,consent:true,by:who(c),at:c.now})
  event(c,command,null,row.id,{});return row
 }
 const invoice=find(c.s,'invoice',p.invoiceId);expectVersion(invoice,p.version)
 if(!['approved','exported'].includes(invoice.status))fail('AR_INVOICE','Use an approved immutable invoice.')
 const accountId=creditAccount(c.s,invoice.billing?.accountId);if(!accountId)fail('AR_ACCOUNT','An explicit invoice payer account is required.')
 let value:any
 if(command==='ar.invoice'){
  if(rows(c.s,'arInvoice').some(r=>r.invoiceId===invoice.id))fail('AR_DUPLICATE','This invoice already retains its original terms approval.')
  const account=find(c.s,'customerAccount',accountId),terms=latestLedger(c.s,'arTerms',r=>r.accountId===account.id)
  if(!terms||!terms.active||terms.by.id!==c.actor.id||terms.id!==p.termsId||terms.accountVersion!==account.version)fail('AR_TERMS','Review the current active terms for this unchanged account.')
  const statement=accountStatement(c.s,account.id,c.now.slice(0,10))
  if(statement.outstandingCents>terms.limitCents)fail('AR_LIMIT','The current account balance exceeds its approved credit limit.')
  const dueOn=new Date(Date.parse(c.now.slice(0,10))+terms.days*86400000).toISOString().slice(0,10)
  const fleet=account.kind==='fleet'
  if(fleet&&(!account.authorizerId||p.authorizerId!==account.authorizerId||invoice.billing?.authorizer?.id!==account.authorizerId))fail('FLEET_AUTHORIZER','Record approval from the fleet’s current allowed authorizer; a driver alone cannot approve terms.')
  value={accountId:account.id,invoiceId:invoice.id,invoiceRevision:invoice.revision,invoiceTotalCents:invoice.totals.totalCents,terms:structuredClone(terms),reviewedOutstandingCents:statement.outstandingCents,dueOn,po:fleet?text(p.po,'fleet purchase order'):null,authorizerId:fleet?account.authorizerId:null,evidence,by:who(c),at:c.now,label:'Recorded commercial terms; no payment, handover authority or outbound message.'}
 }else if(command==='ar.dispute')value={accountId,invoiceId:invoice.id,status:p.status==='resolved'?'resolved':p.status==='open'?'open':fail('INPUT','Choose open or resolved.',null,400),evidence,by:who(c),at:c.now}
 else value={accountId,invoiceId:invoice.id,promisedOn:utcDate(p.promisedOn),amountCents:integer(p.amountCents,'promised USD cents',1),evidence,by:who(c),at:c.now}
 if(command==='ar.promise'&&(value.promisedOn<c.now.slice(0,10)||value.amountCents>invoiceBalance(c.s,invoice).outstandingCents))fail('AR_PROMISE','A promise must be current and within the outstanding balance.')
 const kind=command==='ar.invoice'?'arInvoice':command==='ar.dispute'?'arDispute':'arPromise',row=put(c.s,kind,{...value,stateVersion:c.s.version});event(c,command,invoice.jobId,row.id,{});return row
}

/** Open terms release is an explicit current-owner choice, never a payment observation. */
export function openTermsRelease(s:State,invoice:Row,ownerId:string,assignmentId:unknown){
 const assignment=rows(s,'arInvoice').find(r=>r.id===assignmentId&&r.invoiceId===invoice.id)
 if(!assignment||assignment.by.id!==ownerId||assignment.invoiceRevision!==invoice.revision||assignment.invoiceTotalCents!==invoice.totals.totalCents)fail('AR_RELEASE','Use this current owner’s reviewed terms assignment for the exact invoice.')
 const accountId=creditAccount(s,invoice.billing?.accountId),account=find(s,'customerAccount',accountId)
 const terms=latestLedger(s,'arTerms',r=>r.accountId===accountId)
 if(account.mergedInto||assignment.accountId!==account.id||!terms?.active||terms.by.id!==ownerId||terms.accountVersion!==account.version)fail('AR_RELEASE','The current owner must review active terms for this unchanged payer account.')
 const statement=accountStatement(s,account.id,assignment.at.slice(0,10))
 if(statement.outstandingCents>terms.limitCents)fail('AR_LIMIT','The current account balance exceeds its approved credit limit.')
 if(account.kind==='fleet'&&(assignment.authorizerId!==account.authorizerId||invoice.billing?.authorizer?.id!==account.authorizerId))fail('FLEET_AUTHORIZER','Review the current fleet authorizer before release on account.')
 return {assignment:structuredClone(assignment),currentApproval:structuredClone(terms),accountId:account.id,accountName:account.name,dueOn:assignment.dueOn,outstandingCents:invoiceBalance(s,invoice).outstandingCents,label:'Released on account terms; balance due '+assignment.dueOn}
}

export function balanceReminderReview(s:State,actor:{id:string},p:any,now:string){
  const invoice=find(s,'invoice',p.invoiceId);expectVersion(invoice,p.version)
  const accountId=creditAccount(s,invoice.billing?.accountId);if(!accountId)fail('AR_ACCOUNT','Review an explicit commercial payer first.');const account=find(s,'customerAccount',accountId),terms=latestLedger(s,'arTerms',r=>r.accountId===accountId)
  if(!terms?.active||terms.by.id!==actor.id||terms.accountVersion!==account.version)fail('AR_TERMS','The current owner must review active terms for the unchanged account.')
  const item=accountStatement(s,accountId,now.slice(0,10)).invoices.find(i=>i.invoiceId===invoice.id)
  if(!item?.chaseEligible||!item.terms)fail('AR_SUPPRESSED','No reminder for a paid, disputed or promised balance, or an invoice without terms.')
  if(p.outstandingCents!==item.balance.outstandingCents)fail('AR_BALANCE','Review the current outstanding balance before sending.')
  const contact=find(s,'contact',account.billingContactId)
  if(!account.contactIds.includes(contact.id)||contact.communication!=='email'||!contact.email||p.to!==contact.email)fail('AR_RECIPIENT','Review the current billing contact email and its email preference.')
  if(p.consent!==true||p.confirm!=='send-balance-reminder')fail('AR_CONSENT','Explicitly confirm consent for this exact balance reminder.')
  return {invoice,accountId,terms,item,contact}
}
export function balanceReminderContent(invoice:Row,item:any){
 return 'Your repair shop requests payment of the recorded outstanding balance for invoice '+invoice.number+': USD '+(item.balance.outstandingCents/100).toFixed(2)+'. Balance due '+item.terms!.dueOn+'. Please contact the shop about payment or a dispute. Recorded tender is not independent bank verification.'
}
