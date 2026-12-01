import {actor,insist,same,whole} from './finance-values.mjs'
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value
const evidence=row=>actor(row.by,['owner'])&&typeof row.evidence==='string'&&row.evidence.trim().length>0&&row.evidence.length<=2000&&Number.isFinite(Date.parse(row.at))
const amountFields=['invoicedCents','creditedCents','paidCents','excessAppliedCents','outstandingCents']
const instant=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))
const identified=value=>value&&typeof value.id==='string'&&whole(value.revision,1)
const signed=row=>row.signature?.name&&row.signature.consent&&instant(row.signature.at)
function sameVisit(source,job){
 return source.jobId===job.id&&source.assetId===job.assetId
}
async function validateStatementInterval(repair,invoice,job,issuedAt,get){
 const {downtime,recordedCustody:custody}=repair
 insist(typeof downtime?.label==='string'&&instant(downtime.from)&&downtime.from===job.startAt&&
  downtime.to===(job.completedAt??null)&&
  (downtime.to===null||(instant(downtime.to)&&Date.parse(downtime.to)<=issuedAt)),'ar_fleet_statement_interval')
 insist(typeof custody?.label==='string'&&typeof custody.reason==='string'&&['recorded','open','unknown'].includes(custody.status)&&
  same(custody.invoice??null,{id:invoice.id,revision:invoice.revision,number:invoice.number,chargeCents:repair.invoicedCents}),'ar_fleet_statement_custody')
 if(custody.status==='unknown'){
  insist([custody.from,custody.to,custody.durationMs,custody.intake,custody.comparison,custody.handover].every(value=>value===null),'ar_fleet_statement_custody')
  return
 }
 insist(identified(custody.intake),'ar_fleet_statement_intake')
 const intake=await get('intake',custody.intake.id)
 insist(sameVisit(intake,job)&&intake.phase==='before'&&signed(intake)&&
  custody.intake.revision===intake.version&&custody.intake.sequence===intake.n&&
  instant(custody.from)&&custody.from===custody.intake.observedAt&&custody.from===intake.capturedAt&&
  instant(intake.at)&&custody.intake.recordedAt===intake.at&&Date.parse(custody.from)<=Date.parse(intake.at)&&Date.parse(intake.at)<=issuedAt,'ar_fleet_statement_intake')
 if(custody.status==='open'){
  insist([custody.to,custody.durationMs,custody.comparison,custody.handover].every(value=>value===null),'ar_fleet_statement_custody')
  return
 }
 insist(identified(custody.handover)&&identified(custody.comparison),'ar_fleet_statement_handover')
 const handover=await get('handover',custody.handover.id),comparison=await get('intakeComparison',custody.comparison.id)
 insist(sameVisit(handover,job)&&handover.invoiceId===invoice.id&&handover.comparison?.id===comparison.id&&
  handover.comparison?.source?.id===intake.id&&sameVisit(comparison,job)&&comparison.intakeId===intake.id&&signed(comparison)&&
  custody.comparison.revision===comparison.version&&custody.handover.revision===handover.version&&
  instant(comparison.at)&&custody.comparison.recordedAt===comparison.at&&Date.parse(intake.at)<=Date.parse(comparison.at)&&
  instant(custody.to)&&custody.to===custody.handover.recordedAt&&custody.to===handover.at&&Date.parse(comparison.at)<=Date.parse(custody.to)&&Date.parse(custody.to)<=issuedAt&&
  custody.durationMs===Date.parse(custody.to)-Date.parse(custody.from),'ar_fleet_statement_handover')
}
function checkStatementTotals(totals,rows){
 insist(totals&&amountFields.every(key=>whole(totals[key],key==='paidCents'?Number.MIN_SAFE_INTEGER:0)&&totals[key]===rows.reduce((sum,r)=>sum+r[key],0)),'ar_fleet_statement_totals')
}
async function validateFleetStatement(statement,get){
 insist(statement.version===1&&statement.currency==='USD'&&actor(statement.by,['owner'])&&typeof statement.accountName==='string'&&
  typeof statement.reference==='string'&&statement.reference.trim()&&statement.reference.length<=200&&date(statement.issuedOn)&&
  instant(statement.issuedAt)&&new Date(statement.issuedAt).toISOString()===statement.issuedAt&&statement.issuedOn===statement.issuedAt.slice(0,10)&&
  Array.isArray(statement.vehicles)&&statement.vehicles.length>0,'ar_fleet_statement')
 const issuedAt=Date.parse(statement.issuedAt)
 const assets=new Set(),invoices=new Set()
 for(const vehicle of statement.vehicles){
  insist(vehicle&&typeof vehicle.assetId==='string'&&typeof vehicle.vehicle==='string'&&
   (vehicle.identifier===undefined||typeof vehicle.identifier==='string')&&!assets.has(vehicle.assetId)&&
   Array.isArray(vehicle.repairs)&&vehicle.repairs.length>0,'ar_fleet_statement_vehicle')
  assets.add(vehicle.assetId)
  let retainedIdentity=false
  for(const repair of vehicle.repairs){
   insist(repair&&typeof repair.invoiceId==='string'&&typeof repair.assignmentId==='string'&&typeof repair.jobId==='string'&&!invoices.has(repair.invoiceId),'ar_fleet_statement_repair')
   invoices.add(repair.invoiceId)
   const invoice=await get('invoice',repair.invoiceId),job=await get('job',repair.jobId),terms=await get('arInvoice',repair.assignmentId)
   insist(['approved','exported'].includes(invoice.status)&&invoice.jobId===job.id&&job.assetId===vehicle.assetId&&invoice.number===repair.number&&invoice.revision===repair.invoiceRevision&&
    invoice.totals.totalCents===repair.invoicedCents&&terms.accountId===statement.accountId&&terms.invoiceId===invoice.id&&
    terms.dueOn===repair.dueOn&&terms.po===repair.po&&Date.parse(terms.at)<=issuedAt,'ar_fleet_statement_source')
   if(invoice.customer?.label===vehicle.vehicle&&
      (vehicle.identifier===undefined||invoice.customer.identifier===vehicle.identifier))retainedIdentity=true
   const net=repair.invoicedCents-repair.creditedCents-repair.paidCents
   insist(amountFields.every(key=>whole(repair[key],key==='paidCents'?Number.MIN_SAFE_INTEGER:0))&&
    repair.excessAppliedCents===Math.max(0,-net)&&repair.outstandingCents===Math.max(0,net),'ar_fleet_statement_balance')
   await validateStatementInterval(repair,invoice,job,issuedAt,get)
  }
  insist(retainedIdentity,'ar_fleet_statement_vehicle_identity')
  checkStatementTotals(vehicle.totals,vehicle.repairs)
 }
 checkStatementTotals(statement.totals,statement.vehicles.map(v=>v.totals))
}
export async function validateReceivables({get,each}){
 const account=async id=>{const seen=new Set();while(id){insist(!seen.has(id),'ar_account_cycle');seen.add(id);const row=await get('customerAccount',id);if(!row.mergedInto)return row.id;id=row.mergedInto}return null}
 for await(const terms of each('arTerms')){
  await get('customerAccount',terms.accountId)
  insist(evidence(terms)&&whole(terms.stateVersion)&&whole(terms.accountVersion,1)&&whole(terms.days,1,365)&&whole(terms.limitCents,1,1000000000)&&typeof terms.active==='boolean'&&terms.consent===true,'ar_terms')
 }
 for await(const assigned of each('arInvoice')){
  const invoice=await get('invoice',assigned.invoiceId),terms=await get('arTerms',assigned.terms?.id)
  insist(await account(assigned.accountId)===await account(invoice.billing?.accountId),'ar_invoice_account')
  insist(evidence(assigned)&&whole(assigned.stateVersion)&&same(assigned.terms,terms)&&terms.active&&terms.accountId===assigned.accountId&&assigned.invoiceRevision===invoice.revision&&assigned.invoiceTotalCents===invoice.totals.totalCents&&whole(assigned.reviewedOutstandingCents)&&assigned.reviewedOutstandingCents<=terms.limitCents&&date(assigned.dueOn)&&assigned.dueOn===new Date(Date.parse(assigned.at.slice(0,10))+terms.days*86400000).toISOString().slice(0,10),'ar_invoice')
  if(invoice.billing?.kind==='fleet')insist(assigned.authorizerId===invoice.billing.authorizer?.id&&typeof assigned.po==='string'&&assigned.po.trim(),'ar_fleet_authorizer')
 }
 for await(const statement of each('arFleetStatement'))await validateFleetStatement(statement,get)
 for(const kind of ['arDispute','arPromise'])for await(const row of each(kind)){
  await get('invoice',row.invoiceId);await get('customerAccount',row.accountId)
  insist(evidence(row)&&whole(row.stateVersion),'ar_instruction')
  if(kind==='arDispute')insist(['open','resolved'].includes(row.status),'ar_dispute')
  else insist(date(row.promisedOn)&&row.promisedOn>=row.at.slice(0,10)&&whole(row.amountCents,1,1000000000),'ar_promise')
 }
 for await(const basis of each('taxCreditBasis')){
  const note=await get('creditNote',basis.creditNoteId)
  insist(evidence(basis)&&basis.invoiceId===note.invoiceId&&basis.accountId===note.accountId&&typeof basis.legalBasis==='string'&&basis.legalBasis.trim()&&Array.isArray(basis.allocations)&&basis.allocations.length>0&&basis.allocations.length<=100&&new Set(basis.allocations.map(a=>a.paymentId)).size===basis.allocations.length,'tax_credit_basis')
  let redirected=false
  for await(const refund of each('refund'))if(refund.creditNoteId===note.id&&refund.redirect?.destination==='account-credit'){redirected=true;insist(basis.allocations.length===1&&basis.allocations[0].paymentId===refund.paymentId,'tax_credit_redirect_source')}
  insist((note.destination==='account-credit'||redirected)&&basis.at>=note.at,'tax_credit_destination')
  let sum=0
  for(const a of basis.allocations){
   const payment=await get('payment',a.paymentId)
   let cleared=payment.method==='cash'||payment.method==='stripe'&&payment.verified===true
   if(['check','other'].includes(payment.method))for await(const clear of each('tenderClearance'))if(clear.sourceId===(payment.depositId??payment.id)&&clear.sourceKind===(payment.depositId?'deposit':'payment')&&clear.observedOn<=basis.at.slice(0,10))cleared=true
   insist(payment.invoiceId===note.invoiceId&&cleared&&payment.at<=note.at&&whole(a.amountCents,1)&&a.amountCents<=payment.amountCents,'tax_credit_source')
   let reserved=0
   for await(const other of each('taxCreditBasis'))for(const allocation of other.allocations??[])if(allocation.paymentId===payment.id)reserved+=allocation.amountCents
   for await(const refund of each('refund'))if(refund.paymentId===payment.id){let mapped=false;for await(const mappedBasis of each('taxCreditBasis'))if(mappedBasis.creditNoteId===refund.creditNoteId)mapped=true;if(!mapped)reserved+=refund.amountCents}
   insist(whole(reserved)&&reserved<=payment.amountCents,'tax_credit_source_capacity')
   sum+=a.amountCents
  }
  insist(sum===note.totals.totalCents,'tax_credit_sum')
 }
 for await(const reminder of each('arReminder')){
  const invoice=await get('invoice',reminder.invoiceId),assignment=await get('arInvoice',reminder.assignmentId),terms=await get('arTerms',reminder.termsId)
  insist(evidence(reminder)&&reminder.invoiceRevision===invoice.revision&&assignment.invoiceId===invoice.id&&assignment.accountId===reminder.accountId&&terms.accountId===reminder.accountId&&terms.by.id===reminder.by.id&&whole(reminder.outstandingCents,1)&&date(reminder.dueOn)&&reminder.dueOn===assignment.dueOn&&typeof reminder.to==='string'&&typeof reminder.content==='string'&&typeof reminder.consentEvidence==='string'&&reminder.consentEvidence.trim()&&typeof reminder.reference==='string'&&['unconfirmed','accepted','development','failed','uncertain'].includes(reminder.status),'ar_reminder')
 }
 const policies=[]
 for await(const policy of each('balanceReviewPolicy')){
  insist(policy.version===1&&whole(policy.revision,1)&&evidence(policy)&&typeof policy.name==='string'&&policy.name.trim()&&Array.isArray(policy.days)&&policy.days.length>0&&policy.days.length<=8&&policy.days.every((day,i)=>whole(day,0,30)&&(!i||day>policy.days[i-1])),'balance_review_policy')
  if(policy.previousId){const previous=await get('balanceReviewPolicy',policy.previousId);insist(previous.revision+1===policy.revision,'balance_policy_predecessor')}else insist(policy.revision===1,'balance_policy_first')
  insist(!policies.includes(policy.revision),'balance_policy_unique');policies.push(policy.revision)
 }
 for await(const plan of each('balanceReviewPlan')){
  const invoice=await get('invoice',plan.invoiceId),assignment=await get('arInvoice',plan.assignmentId),terms=await get('arTerms',plan.termsId),policy=await get('balanceReviewPolicy',plan.policy?.id)
  await get('contact',plan.contactId)
  insist(evidence(plan)&&same(plan.policy,policy)&&whole(plan.invoiceVersion,1)&&plan.invoiceVersion<=invoice.version&&plan.jobId===invoice.jobId&&assignment.invoiceId===invoice.id&&assignment.accountId===plan.accountId&&terms.accountId===plan.accountId&&whole(plan.contactVersion,1)&&typeof plan.to==='string'&&plan.to.trim()&&Number.isFinite(Date.parse(plan.startAt)),'balance_review_plan')
  insist(Array.isArray(plan.steps)&&same(plan.steps,policy.days.map((day,i)=>({n:i+1,day,dueAt:new Date(Date.parse(plan.startAt)+day*86400000).toISOString()}))),'balance_review_plan_steps')
  if(plan.stoppedAt)insist(actor(plan.stoppedBy,['owner'])&&Number.isFinite(Date.parse(plan.stoppedAt))&&typeof plan.stopReason==='string'&&plan.stopReason.trim(),'balance_review_plan_stop')
 }
 const usedSteps=[]
 for await(const schedule of each('outreach'))if(schedule.reviewPlanId){
  const plan=await get('balanceReviewPlan',schedule.reviewPlanId),step=plan.steps.find(s=>s.n===schedule.reviewStep)
  insist(schedule.kind==='balance'&&whole(schedule.reviewPlanVersion,1)&&schedule.reviewPlanVersion<=plan.version&&schedule.subjectId===plan.invoiceId&&schedule.invoiceVersion===plan.invoiceVersion&&schedule.termsId===plan.termsId&&schedule.assignmentId===plan.assignmentId&&schedule.by.id===plan.by.id&&step&&step.dueAt<=schedule.at,'balance_review_step_approval')
  const key=plan.id+':'+step.n;insist(!usedSteps.includes(key),'balance_review_step_unique');usedSteps.push(key)
 }
 for await(const schedule of each('outreach')){
  if(schedule.kind!=='balance'||schedule.policy!=='one-approved-balance-email-v2')continue
  const permission=schedule.permission,invoice=await get('invoice',schedule.subjectId),contact=await get('contact',permission?.contactId),accountRow=await get('customerAccount',permission?.accountId)
  insist(permission?.purpose==='balance-reminder'&&permission.channel==='email'&&permission.invoiceId===invoice.id&&permission.to===schedule.to&&whole(permission.contactVersion,1)&&permission.contactVersion<=contact.version&&whole(permission.accountVersion,1)&&permission.accountVersion<=accountRow.version&&actor(permission.recordedBy,['owner'])&&same(permission.recordedBy,schedule.by)&&permission.recordedAt===schedule.at&&Number.isFinite(Date.parse(permission.consentedAt))&&permission.consentedAt<=permission.recordedAt,'balance_permission')
  insist(['customer-email','telephone','in-person','signed-writing'].includes(permission.captureChannel)&&typeof permission.wording==='string'&&permission.wording.trim()&&permission.wordingVersion==='balance-permission-v1'&&typeof permission.reference==='string'&&permission.reference.trim()&&typeof permission.evidence==='string'&&permission.evidence.trim(),'balance_permission_source')
 }
 const steps=[],tasks=[]
 for await(const step of each('balanceReminderStep')){
  const schedule=await get('outreach',step.scheduleId),invoice=await get('invoice',step.invoiceId)
  insist(step.version===1&&whole(step.sequenceVersion,1)&&schedule.kind==='balance'&&schedule.policy==='one-approved-balance-email-v2'&&step.invoiceId===schedule.subjectId&&step.jobId===invoice.jobId&&step.accountId===schedule.permission.accountId&&same(step.permission,schedule.permission),'balance_step')
  const expected=Object.fromEntries(['by','at','invoiceVersion','assignmentId','termsId','contactVersion','to','content','dueAt','expiresAt','timeZone','allowedStart','allowedEnd'].map(k=>[k,schedule[k]]))
  insist(same(step.approval,expected),'balance_step_approval')
  if(step.previousId){const previous=await get('balanceReminderStep',step.previousId);insist(previous.invoiceId===step.invoiceId&&previous.sequenceVersion+1===step.sequenceVersion,'balance_step_predecessor')}
  else insist(step.sequenceVersion===1,'balance_step_first')
  insist(!steps.some(x=>x.invoiceId===step.invoiceId&&x.sequenceVersion===step.sequenceVersion),'balance_step_unique');steps.push(step)
 }
 for await(const task of each('balanceReminderTask')){
  const schedule=await get('outreach',task.scheduleId),invoice=await get('invoice',task.invoiceId),assignment=await get('arInvoice',task.assignmentId)
  insist(task.version===1&&schedule.kind==='balance'&&['failed','uncertain'].includes(schedule.status)&&task.invoiceId===schedule.subjectId&&task.invoiceVersion===schedule.invoiceVersion&&task.invoiceRevision===invoice.revision&&task.assignmentId===schedule.assignmentId&&task.termsId===schedule.termsId&&task.accountId===assignment.accountId&&task.jobId===invoice.jobId&&whole(task.scheduleVersion,1)&&task.scheduleVersion<=schedule.version&&task.assignedRole==='owner'&&Number.isFinite(Date.parse(task.openedAt)),'balance_task')
  tasks.push(task)
  insist(same(task.originalOutcome,{status:schedule.status,provider:schedule.provider,claimedAt:schedule.claimedAt,outcomeAt:schedule.outcomeAt,providerReference:schedule.providerReference??'',reason:schedule.outcomeReason??''}),'balance_task_outcome')
 }
 for await(const schedule of each('outreach'))if(schedule.kind==='balance'&&schedule.policy==='one-approved-balance-email-v2'){insist(steps.some(step=>step.scheduleId===schedule.id),'balance_step_missing');if(['failed','uncertain'].includes(schedule.status))insist(tasks.some(task=>task.scheduleId===schedule.id),'balance_task_missing')}
 for await(const resolution of each('balanceReminderResolution')){
  const schedule=await get('outreach',resolution.scheduleId),invoice=await get('invoice',resolution.invoiceId),assignment=await get('arInvoice',resolution.assignmentId),terms=await get('arTerms',resolution.termsId)
  insist(evidence(resolution)&&resolution.version===1&&whole(resolution.scheduleVersion,1)&&resolution.scheduleVersion<=schedule.version&&schedule.kind==='balance'&&['failed','uncertain'].includes(schedule.status),'balance_resolution')
  insist(schedule.subjectId===invoice.id&&schedule.invoiceVersion===resolution.invoiceVersion&&resolution.invoiceVersion<=invoice.version&&resolution.invoiceRevision===invoice.revision&&schedule.assignmentId===assignment.id&&schedule.termsId===terms.id&&assignment.invoiceId===invoice.id&&assignment.accountId===resolution.accountId&&terms.accountId===resolution.accountId&&resolution.jobId===invoice.jobId,'balance_resolution_sources')
  const original={status:schedule.status,provider:schedule.provider,claimedAt:schedule.claimedAt,outcomeAt:schedule.outcomeAt,...(resolution.receiptVersion===2?{providerReference:schedule.providerReference??'',reason:schedule.outcomeReason??''}:{})}
  insist(same(resolution.originalOutcome,original)&&resolution.at>=schedule.at,'balance_resolution_outcome')
 }
 for await(const receipt of each('handover')){
  const release=receipt.settlement?.accountTerms
  if(!release)continue
  const assignment=await get('arInvoice',release.assignment?.id),approval=await get('arTerms',release.currentApproval?.id),invoice=await get('invoice',receipt.invoiceId)
  insist(same(release.assignment,assignment)&&same(release.currentApproval,approval)&&approval.active&&approval.accountId===assignment.accountId&&release.accountId===assignment.accountId&&assignment.invoiceId===invoice.id&&assignment.invoiceRevision===invoice.revision&&assignment.invoiceTotalCents===invoice.totals.totalCents&&release.dueOn===assignment.dueOn&&whole(release.outstandingCents)&&release.outstandingCents<=invoice.totals.totalCents&&actor(receipt.by,['owner'])&&assignment.by.id===receipt.by.id&&approval.by.id===receipt.by.id&&release.label==='Released on account terms; balance due '+assignment.dueOn&&receipt.settlement.label===release.label,'ar_handover_snapshot')
 }
 for await(const row of each('tenderClearance')){
  insist(['payment','deposit'].includes(row.sourceKind),'clearance_source_kind')
  const source=await get(row.sourceKind,row.sourceId)
  insist(evidence(row)&&['check','other'].includes(source.method)&&!source.depositId&&date(row.observedOn)&&row.observedOn>=source.at.slice(0,10)&&row.observedOn<=row.at.slice(0,10),'tender_clearance')
 }
}
