import {serviceAgreementsPanel} from './service-agreements'
import {balanceReviewPolicy} from '../balance-review-plans'
import {balanceReminderReviews} from '../balance-reminder-recovery'
import {outreachPanel} from './outreach'
import {balanceReminderContent,accountStatement,fleetStatements,fleetTermInvoices,latestLedger,type FleetStatement} from '../receivables'
import {checkReturnsPanel} from './returns'
import {checkReturnFor} from '../payments'
import {filingTax} from '../filing-tax'
import {creditAccount} from '../credits'
import {fail,type Row,type State} from '../model'
import {area,box,e,field,form,money,rows,select,when} from './common'
const evidence=()=>area('Account instruction and owner review evidence','evidence','','required maxlength="2000"')
function custodyEvidence(item:Pick<ReturnType<typeof accountStatement>['invoices'][number],'jobId'|'recordedCustody'>){
 const c=item.recordedCustody,repair='/app/jobs/'+e(item.jobId)
 const source=(name:string,r:any,href:string)=>`<li><a href="${href}">${name}</a> · <span class="invoice-hash">${e(r.id)}</span> · revision ${e(r.revision)}${r.sequence?' · receipt '+e(r.sequence):''}${r.observedAt?' · observed '+when(r.observedAt):''} · recorded ${when(r.recordedAt)}</li>`
 return `<div data-recorded-custody="${c.status}"><p><strong>Recorded custody evidence · ${c.status==='recorded'?'Recorded interval':c.status==='open'?'Open interval':'Unknown interval'}</strong></p><p>${e(c.label)} ${e(c.reason)}</p>${c.intake?`<p>Observed intake ${when(c.from)} · handover ${c.to?when(c.to):'unknown or open'}${c.durationMs!==null?' · elapsed '+e((c.durationMs/3600000).toFixed(2))+' hours':''}</p>`:''}<details><summary>Inspect custody and invoice sources</summary><ul>${c.intake?source('Signed before-condition intake',c.intake,repair+'/intake#intake-'+e(c.intake.id)):''}${c.comparison?source('Signed checklist comparison',c.comparison,repair+'/intake#comparison-'+e(c.comparison.id)):''}${c.handover?source('Documented handover',c.handover,repair+'/return#handover-receipt'):''}<li><a href="/app/invoices/${e(c.invoice.id)}">Frozen invoice charge ${money(c.invoice.chargeCents)}</a> · <span class="invoice-hash">${e(c.invoice.id)}</span> · revision ${e(c.invoice.revision)}</li></ul></details></div>`
}
const statementAmounts=(row:FleetStatement['totals'])=>`Invoiced ${money(row.invoicedCents)} · Credits ${money(row.creditedCents)} · Net payments ${money(row.paidCents)}${row.excessAppliedCents?' · Excess applied '+money(row.excessAppliedCents):''} · <strong>Open balance ${money(row.outstandingCents)}</strong>`
function fleetStatementPanel(s:State,account:Row){
 const saved=fleetStatements(s,account.id)
 const issue=fleetTermInvoices(s,account.id).length
  ?form('ar.issueFleetStatement','','Issue fleet statement',{accountId:account.id,version:account.version,reference:crypto.randomUUID()})
  :'<p>Assign reviewed terms to an invoice to issue a fleet statement.</p>'
 const history=saved.length?`<ul class="list">${saved.map(row=>`<li class="plain"><a href="/app/receivables/statements/${e(row.id)}">${e(row.issuedOn)} fleet statement</a> · ${when(row.issuedAt)} · ${money(row.totals.outstandingCents)} open</li>`).join('')}</ul>`:''
 return box('Fleet statements','<p>Issue a dated copy of this fleet’s reviewed term invoices and their current balances.</p>'+issue+history)
}
export function fleetStatementPage(statement:FleetStatement){
 const back='/app/receivables?'+new URLSearchParams({accountId:statement.accountId})
 const summary=box('Fleet total',`<p>Issued <time datetime="${e(statement.issuedAt)}">${e(statement.issuedAt.replace('T',' ').replace(/\.\d{3}Z$/,' UTC'))}</time> for ${e(statement.accountName)} · USD</p>
 <p>${statementAmounts(statement.totals)}</p>
 <p>Net payments reflect recorded allocations after refunds, returned tender and tender moved to account credit.</p>
 <p><a href="/api/mallet/receivables/statements/${e(statement.id)}?format=csv">Download statement CSV</a></p>`)
 const vehicles=statement.vehicles.map(vehicle=>box(vehicle.vehicle,`${vehicle.identifier?`<p>Vehicle identifier ${e(vehicle.identifier)}</p>`:''}<p>${statementAmounts(vehicle.totals)}</p><ul class="list">${vehicle.repairs.map(repair=>{
  const job='/app/jobs/'+e(repair.jobId)
  const interval=repair.recordedCustody.status==='recorded'?custodyEvidence(repair):`<p>Booked ${when(repair.downtime.from)} · completed ${repair.downtime.to?when(repair.downtime.to):'Pending'}. ${e(repair.downtime.label)}</p>`
  return `<li class="plain"><p><a href="${job}">Open repair</a> · <a href="/app/invoices/${e(repair.invoiceId)}">${e(repair.number)}</a> · Due ${e(repair.dueOn)} · PO ${e(repair.po)}</p><p>${statementAmounts(repair)}</p>${interval}</li>`
 }).join('')}</ul>`)).join('')
 return '<div class="narrow"><p><a href="'+e(back)+'">Back to commercial receivables</a></p>'+summary+vehicles+'</div>'
}
function cents(input:any,fieldName:string,target:string){if(!/^\d+(?:\.\d{1,2})?$/.test(String(input[fieldName]??'')))fail('INPUT','Enter USD with at most two decimal places.',null,400);input[target]=Math.round(Number(input[fieldName])*100)}
export function receivablesInput(input:any){
 if(input.command==='ar.saveBalanceReviewPolicy')input.days=String(input.days??'').split(',').map((d:string)=>d.trim()).filter(Boolean).map(Number)
 if(input.command==='ar.planBalanceReviews'){input.policyRevision=Number(input.policyRevision);input.outstandingCents=Number(input.outstandingCents)}
 if(input.balanceReviewSource){const [id,version,step]=String(input.balanceReviewSource).split(':');input.reviewPlanId=id;input.reviewPlanVersion=Number(version);input.reviewStep=Number(step)}
 if(input.command==='ar.terms'){input.days=Number(input.days);cents(input,'limitUsd','limitCents');input.active=input.active==='yes';input.consent=input.consent==='yes'}
 if(input.command==='tax.creditBasis'){input.allocations=[];for(const name of Object.keys(input).filter(n=>n.startsWith('basisUsd_')&&String(input[n]).trim()!=='')){cents(input,name,'_basisCents');if(input._basisCents>0)input.allocations.push({paymentId:name.slice(9),amountCents:input._basisCents})}}
 if(input.command==='ar.remind'){input.outstandingCents=Number(input.outstandingCents);input.consent=input.consent==='yes'}
 if(input.command==='ar.resolveBalanceReminder')input.invoiceVersion=Number(input.invoiceVersion)
 if(input.command==='ar.promise')cents(input,'amountUsd','amountCents')
}
export function receivablesPage(s:any,accountId:string,asOf:string,reviewBalanceEmails=false){
 const allAccounts=rows(s,'customerAccount'),accounts=allAccounts.filter(a=>!a.mergedInto)
 const selected=allAccounts.find(a=>a.id===accountId)
 const selectedId=creditAccount(s,selected?.id)
 const account=accounts.find(a=>a.id===selectedId)
 let body='<p><a href="/app/accounts?manage=all">Customer accounts</a> · <a href="/app/deposits">Deposits & customer credit</a></p><p>Current customer account balances and owner-reviewed commercial terms. Terms changes never record payment or send a reminder. The current owner separately selects account terms at handover or explicitly consents to a balance email. Returned paper checks reopen the balance at the original invoice’s due date.</p>'
 body+='<form method="get" action="/app/receivables">'+select('Customer account','accountId',[['','Choose an account'],...accounts.map(a=>[a.id,a.name] as [string,string])],account?.id??accountId)+field('Age balances at UTC date','asOf','date',asOf,'required')+'<button>Review statement</button></form>'
 const openTasks=balanceReminderReviews(s,accountId).filter(r=>!r.resolution).length
 body+='<p>'+openTasks+' balance email'+(openTasks===1?' needs':'s need')+' owner review. <a href="/app/receivables?'+e(new URLSearchParams({...(account?{accountId:account.id}:{}),asOf,recovery:'balance'}).toString())+'#balance-email-review">Review failed balance emails</a></p>'
 if(reviewBalanceEmails)body+=balanceRecoveryPanel(s,accountId)
 if(!account)return '<div class="narrow">'+body+'</div>'
 const agreements=serviceAgreementsPanel(s,account,new Date().toISOString())
 body+='<p><a href="/app/settings/balance-reviews">Balance review settings</a></p>'
 body+=agreements
 const statement=accountStatement(s,account.id,asOf),terms=latestLedger(s,'arTerms',t=>t.accountId===account.id)
 if(['business','fleet'].includes(account.kind))body+=box('Commercial terms for '+account.name,(terms?`<p>Net ${e(terms.days)} days · limit ${money(terms.limitCents)} · ${terms.active?'Active':'Suspended'} · approved ${when(terms.at)}</p>`:'<p>No approved commercial terms.</p>')+form('ar.terms',field('Net days','days','number',terms?.days??30,'required min="1" max="365" step="1"')+field('Credit limit (USD)','limitUsd','number',(terms?.limitCents??100000)/100,'required min="0.01" step="0.01"')+`<label><input name="active" type="checkbox" value="yes"${!terms||terms.active?' checked':''}> Terms are active</label><label><input name="consent" type="checkbox" value="yes" required> Account explicitly consented to these terms</label>`+evidence(),'Save reviewed terms',{accountId:account.id,version:account.version}))
 body+=box('Current account statement',`<p>${e(statement.basis)}</p><p>Outstanding ${money(statement.outstandingCents)} USD</p><ul>${Object.entries(statement.ageing).map(([label,value])=>`<li>${e(label)}: ${money(value as number)}</li>`).join('')}</ul><p><a href="/api/mallet/receivables?${e(new URLSearchParams({accountId:account.id,asOf}).toString())}">Read statement JSON</a></p>`)
 if(account.kind==='fleet')body+=fleetStatementPanel(s,account)
 for(const item of statement.invoices){const invoice=rows(s,'invoice').find(i=>i.id===item.invoiceId)!,values={invoiceId:invoice.id,version:invoice.version,accountId:account.id}
 let content=`<p><a href="/app/jobs/${e(item.jobId)}">${e(item.number)} · ${e(item.vehicle)}</a> · outstanding ${money(item.balance.outstandingCents)} · ${e(item.bucket)}</p><p>Invoice cost ${money(item.recordedCostCents)} · booked ${when(item.downtime.from)} · completed ${item.downtime.to?when(item.downtime.to):'not recorded'}. ${e(item.downtime.label)}</p><p>${item.chaseEligible?'Eligible outstanding balance for a consent-reviewed reminder':'Chasing paused or not due'}. A statement read sends no reminder.</p>`
 content+=checkReturnsPanel(s,invoice,{returnTo:'receivables',accountId:account.id,asOf})
 content+=custodyEvidence(item)
 content+=balanceReviewPlanPanel(s,invoice,item,account)
 if(item.terms)content+=`<p><a href="/app/invoices/${e(invoice.id)}">Issue term invoice</a></p><p>Due ${e(item.terms.dueOn)} · PO ${e(item.terms.po??'not required')} · ${e(item.terms.label)}</p>`
 else if(terms?.active)content+=form('ar.invoice',(account.kind==='fleet'?field('Fleet purchase order','po','text','','required')+select('Allowed fleet authorizer','authorizerId',account.authorizerId?[[account.authorizerId,rows(s,'contact').find(c=>c.id===account.authorizerId)?.name??'Recorded authorizer']]:[['','No allowed authorizer']]):'')+evidence(),'Assign reviewed invoice terms',{...values,termsId:terms.id})
 if(item.dispute)content+=`<p>Dispute ${e(item.dispute.status)} · ${e(item.dispute.evidence)}</p>`
 if(item.promise)content+=`<p>Promised ${money(item.promise.amountCents)} on ${e(item.promise.promisedOn)}</p>`
 const billingContact=rows(s,'contact').find(c=>c.id===account.billingContactId)
 if(item.chaseEligible&&billingContact?.communication==='email'&&billingContact.email)content+=form('ar.remind',`<p>Send this balance to ${e(billingContact.email)}. This requests payment by the recorded due date; it does not claim the balance is overdue. One attempt per reference; no automatic retry.</p>`+evidence()+area('Explicit email consent evidence','consentEvidence','','required maxlength="2000"')+'<label><input name="consent" type="checkbox" value="yes" required> The billing contact consented to this exact balance reminder.</label>','Send consented balance reminder',{...values,outstandingCents:item.balance.outstandingCents,to:billingContact.email,reference:crypto.randomUUID(),confirm:'send-balance-reminder'})
 if(item.chaseEligible&&billingContact?.communication==='email'&&billingContact.email)content+='<p>Exact scheduled email: '+e(balanceReminderContent(invoice,item))+'</p>'+outreachPanel(s,'balance',invoice,{returnTo:'receivables',accountId:account.id,to:billingContact.email,outstandingCents:item.balance.outstandingCents})
 for(const reminder of rows(s,'arReminder').filter(r=>r.invoiceId===invoice.id))content+=`<p>Balance reminder ${when(reminder.at)} · ${reminder.status==='accepted'?'Handed to the mail provider':reminder.status==='development'?'Suppressed in development':e(reminder.status)} · ${e(reminder.to)} · ${money(reminder.outstandingCents)}. Delivery is not verified; no automatic retry.</p>`
 content+=form('ar.dispute' ,select('Dispute status','status',[['open','Open dispute'],['resolved','Resolved dispute']])+evidence(),'Record dispute review',values)
 if(item.balance.outstandingCents>0)content+=form('ar.promise',field('Promised UTC date','promisedOn','date','','required')+field('Promised amount (USD)','amountUsd','number','','required min="0.01" step="0.01"')+evidence(),'Record payment promise',values)
 body+=box(item.number,content,{id:'ar-'+invoice.id})
 }
 return '<div class="narrow">'+body+'</div>'
}
export function filingPage(s:any,from:string,to:string){
 const report=filingTax(s,from,to)
 let body='<p><a href="/app/tax/custody">Certificates & invoice tax</a></p><form method="get" action="/app/tax/filing">'+field('From UTC date','from','date',from,'required')+field('Through UTC date','to','date',to,'required')+'<button>Review filing period</button></form>'
 body+=box('Filing-period preview',`<p>${e(report.basis)}</p><p>Separate invoice basis: tax ${money(report.invoiceBasis.invoicedTaxCents)} · credit-note tax ${money(report.invoiceBasis.creditedTaxCents)} · net ${money(report.invoiceBasis.netTaxCents)}</p><p>${report.reviewRequired?'Review required; this preview is incomplete.':'No unresolved tender in the current ledger; review jurisdiction and legal basis before filing.'}</p>`+report.groups.map(g=>`<p>${e(g.jurisdiction)} · collected tax ${money(g.collectedTaxCents)} · refund tax ${money(g.refundTaxCents)} · credit tax adjustment ${money(g.creditAdjustmentTaxCents??0)} · net ${money(g.netTaxCents)}</p>`).join('')+report.events.map(r=>`<p><a href="/app/jobs/${e(rows(s,'invoice').find(i=>i.id===r.invoiceId)?.jobId)}">${e(r.number)}</a> · ${e(r.kind)} · ${e(r.date)} · tax ${money(r.taxCents)}${r.receiptOn?' · received '+e(r.receiptOn)+' · allocated '+e(r.allocatedOn):''}${r.originalReceipts?.length?' · original credit basis: '+r.originalReceipts.map((source:any)=>e(source.reference)+' · received '+e(source.receiptOn)+' · '+money(source.amountCents)).join('; '):''}</p>`).join(''))
 for(const note of rows(s,'creditNote').filter(n=>(n.destination==='account-credit'||rows(s,'refund').some(r=>r.creditNoteId===n.id&&r.redirect?.destination==='account-credit'))&&!rows(s,'taxCreditBasis').some(b=>b.creditNoteId===n.id))){
  const payments=rows(s,'payment').filter(r=>r.invoiceId===note.invoiceId&&['cash','stripe','check','other'].includes(r.method)&&!checkReturnFor(s,r.id))
  if(!payments.length)continue
  body+=box('Review original tender for credit '+note.number,`<p>Issued credit ${money(note.totals.totalCents)}; original tax ${money(note.totals.salesTaxCents)}. Identify the exact original receipts. This records the owner’s jurisdiction treatment; Mallet does not verify legal correctness. Review reverses the original credit tax today; later allocation recognizes the destination invoice tax, without new cash. Unattributed or nested credits remain excluded.</p>`+form('tax.creditBasis',payments.map(r=>field(e(r.reference)+' · '+r.method+' · original '+money(r.amountCents),'basisUsd_'+r.id,'number','','min="0.01" step="0.01"')).join('')+area('Owner-reviewed jurisdiction treatment and legal basis','legalBasis','','required maxlength="2000"')+area('Original receipt attribution evidence','evidence','','required maxlength="2000"'),'Record reviewed original tender',{creditNoteId:note.id,version:note.version}))
 }
 body+=box('Excluded amounts requiring review' ,report.excluded.map(r=>`<p>${e(rows(s,'invoice').find(i=>i.id===r.invoiceId)?.number)} · ${r.amountCents===undefined?'':money(r.amountCents)} · ${e(r.reason)}</p>`).join('')||'<p>No excluded amounts.</p>')
 for(const kind of ['deposit','payment'])for(const source of rows(s,kind).filter(r=>['check','other'].includes(r.method)&&!r.depositId&&!(kind==='payment'&&checkReturnFor(s,r.id))&&!rows(s,'tenderClearance').some(c=>c.sourceId===r.id&&c.sourceKind===kind)))body+=box('Record observed clearance',`<p>${e(source.reference)} · ${money(source.amountCents)} · ${e(source.method)}. This records observed bank evidence; it never verifies funds or moves money.</p>`+form('tender.clearance',field('Observed clearance UTC date','observedOn','date','','required')+field('Bank evidence reference','reference','text','','required')+area('Owner-observed bank clearance evidence','evidence','','required'),'Record observed clearance',{sourceId:source.id,sourceKind:kind}))
 return '<div class="narrow">'+body+'</div>'
}

function balanceRecoveryPanel(s:any,accountId:string){
 const reviews=balanceReminderReviews(s,accountId)
 return box('Balance email review','<p>Review failed or uncertain handoffs on demand. A human resolution preserves the original provider outcome and uncertainty. It records no payment, changes no schedule and grants no retry or sending authority.</p>'+ (reviews.length?'<ul class="list">'+reviews.map(r=>{
  const outcome=r.originalOutcome,resolution=r.resolution
  return `<li class="plain" id="balance-review-${e(r.scheduleId)}"><strong>${e(r.number)} · ${money(r.outstandingCents)} · ${resolution?'Review recorded':'Needs owner review'}</strong><p>Original outcome: ${e(outcome.status)} · provider ${e(outcome.provider)} · ${when(outcome.outcomeAt)}. Delivery is not verified; no automatic retry.</p>${r.task?`<p>Owner review task <span class="invoice-hash">${e(r.task.id)}</span> · opened ${when(r.task.openedAt)} · ${resolution?'Closed by recorded human resolution':'Open; no automatic retry'}</p>`:''}<details><summary>Inspect exact balance email references</summary><p>Schedule <span class="invoice-hash">${e(r.scheduleId)}</span> · version ${resolution?.scheduleVersion??r.scheduleVersion} · claimed ${when(outcome.claimedAt)}</p><p><a href="/app/invoices/${e(r.invoiceId)}">${e(r.number)}</a> · retained invoice version ${r.invoiceVersion} · revision ${r.invoiceRevision} · <span class="invoice-hash">${e(r.invoiceId)}</span></p><p>Terms assignment <span class="invoice-hash">${e(r.assignmentId)}</span> · owner approval <span class="invoice-hash">${e(r.termsId)}</span></p><p>Provider reference: ${e(outcome.providerReference||'not returned')} · ${e(outcome.reason)}</p>${r.permission?`<p>Customer permission: ${e(r.permission.wording)} · ${e(r.permission.captureChannel)} · ${when(r.permission.consentedAt)} · source ${e(r.permission.reference)}. Recorded by ${e(r.permission.recordedBy.name)} at ${when(r.permission.recordedAt)}.</p>`:''}${r.step?'<p>Approved sequence version '+e(r.step.sequenceVersion)+'</p>':''}</details>${resolution?`<p>Review receipt <span class="invoice-hash">${e(resolution.id)}</span> · reviewed by ${e(resolution.by.name)} · ${when(resolution.at)}</p><p>${e(resolution.evidence)}</p>`:form('ar.resolveBalanceReminder',area('Human resolution and evidence reference','evidence','','required maxlength="2000"')+'<label><input type="checkbox" name="confirm" value="record-balance-review" required> I reviewed this exact outcome. This records no payment and authorizes no retry or email.</label>','Record human resolution',{id:r.scheduleId,version:r.scheduleVersion,invoiceId:r.invoiceId,invoiceVersion:r.invoiceVersion,assignmentId:r.assignmentId,termsId:r.termsId,accountId:r.accountId})}</li>`
 }).join('')+'</ul>':'<p>No failed or uncertain balance emails.</p>'),{id:'balance-email-review'})
}

export function balanceReviewSettings(s:any){
 const policy=balanceReviewPolicy(s)
 return '<div class="narrow">'+box('Balance review cadence','<p>Plan internal owner reviews using elapsed days after a chosen start. Each step still needs fresh customer permission, current balance review and separate owner approval before one email can be scheduled. No plan sends an email or retries a handoff. Policy revisions apply only to new plans.</p><p><a href="/app/receivables">Commercial receivables</a></p>'+form('ar.saveBalanceReviewPolicy',field('Review policy name','name','text',policy?.name??'Balance reviews','required')+field('Review days after start, comma separated','days','text',policy?.days.join(', ')??'0, 7, 14','required')+area('Reason for this policy revision','evidence','','required maxlength="2000"'),'Save review policy',policy?{id:policy.id,version:policy.version}:{})+rows(s,'balanceReviewPolicy').sort((a:any,b:any)=>b.revision-a.revision).map((r:any)=>'<p>Revision '+e(r.revision)+' · '+e(r.name)+' · review days '+e(r.days.join(', '))+' · '+e(r.by.name)+' · '+when(r.at)+'</p>').join(''))+'</div>'
}
function balanceReviewPlanPanel(s:any,invoice:any,item:any,account:any){
 const policy=balanceReviewPolicy(s),contact=rows(s,'contact').find(r=>r.id===account.billingContactId)
 const plans=rows(s,'balanceReviewPlan').filter(r=>r.invoiceId===invoice.id)
 let content=plans.map((r:any)=>'<li class="plain" id="balance-plan-'+e(r.id)+'"><strong>'+e(r.policy.name)+' · policy revision '+e(r.policy.revision)+(r.stoppedAt?' · stopped':' · internal review tasks')+'</strong><ul>'+r.steps.map((step:any)=>{const schedule=rows(s,'outreach').find(x=>x.reviewPlanId===r.id&&x.reviewStep===step.n);return '<li>Step '+e(step.n)+' · '+when(step.dueAt)+' · '+(schedule?'Email approval recorded; '+e(schedule.status):r.stoppedAt?'Stopped':Date.parse(step.dueAt)>Date.now()?'Upcoming owner review':'Owner review due; no email approved')+'</li>'}).join('')+'</ul>'+(r.stoppedAt?'<p>'+e(r.stopReason)+'</p>':form('ar.stopBalanceReviews',field('Stop internal review reason','reason','text','','required'),'Stop internal reviews',{id:r.id,version:r.version,accountId:account.id}))+'</li>').join('')
 content=content?'<ul class="list">'+content+'</ul>':''
 if(policy&&item.chaseEligible&&contact?.communication==='email')content+=form('ar.planBalanceReviews','<p>Use '+e(policy.name)+' revision '+e(policy.revision)+'. This creates internal reviews only. It records no customer permission and approves no email. After recovery the destination owner must make a fresh plan.</p>'+field('Review plan start with UTC offset','startAt','text','','required')+area('Reason for the internal review plan','evidence','','required maxlength="2000"')+'<label><input type="checkbox" name="confirm" value="plan-balance-reviews" required> Plan reviews only; no email or retry is authorized.</label>','Plan balance reviews',{invoiceId:invoice.id,version:invoice.version,accountId:account.id,to:contact.email,outstandingCents:item.balance.outstandingCents,policyId:policy.id,policyRevision:policy.revision})
 return content?'<details><summary>Internal balance review sequence</summary>'+content+'</details>':''
}
