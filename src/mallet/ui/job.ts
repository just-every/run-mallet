import {repairLabelPanel} from './counter-print'
import {serviceAgreementVisitPanel} from './service-agreements'
import {partsAndLabor,invoiceWork} from './repair-work'
import {invoiceBalance} from '../payments'
import {handoverReceiptForJob} from '../returns'
import {dispatchAvailable,flowRecord,openRepair} from '../flow'
import type {Row,State} from '../model'
import {repairProfit} from '../reports/profitability'
import {margin} from '../reports/profit-money'
import {diagnosticResultsPanel} from './diagnostic-results'
import {assetDetails} from './asset-types'
import {subletPanel} from './sublet'
import {specialPartsPanel} from './special-parts'
import {promisePanel} from './promises'
import {timePanel} from './time'
import {inspectionPanel} from './inspections'
import {estimateCard,supplementForms} from './estimates'
import {repairLines} from './repair-lines'
import {qualityPanel} from './quality'
import {declinedPanel} from './declined-work'
import {mileagePanel} from './mileage'
import {inspectionQuestionPanel,inspectionReportPanel} from './inspection-reports'
import {diagnosisPanel} from './diagnostics'
import {approvalLinksPanel} from './approval'
import {collaborationPanel} from './collaboration'
import {flowPanel} from './flow'
import {e,field,form,box,rows,badge,status,money,join,when,person,type Names} from './common'
import {visitHistory} from './visit-history'
import {human,type Actor} from '../auth'
import {taxPolicy} from '../tax'
import {taxNotice} from './tax'
function pickupReview(state:State,job:Row,invoice:Row|undefined,costInputs:string[]){
 const receipt=handoverReceiptForJob(state,job.id),collection=flowRecord(state,job.id)?.collection
 if(!receipt&&!collection)return ''
 if(!invoice?.approval||invoice.id!==(receipt?.invoiceId??collection?.invoiceId))return ''

 const balance=invoiceBalance(state,invoice),profit=repairProfit(state,job)
 const jobUrl=profit.jobUrl,invoiceUrl='/app/invoices/'+encodeURIComponent(invoice.id)
 const handoverUrl=receipt?'/app/handovers/'+encodeURIComponent(receipt.id)+'/print':jobUrl+'/return'
 const booked=job.createdAt.slice(0,10),reportUrl='/app/reports/profitability?'+new URLSearchParams({from:booked,to:booked})+'#profit-'+encodeURIComponent(job.id)
 const proposed=costInputs[0]??''
 const valid=costInputs.length===1&&/^-?\d{1,8}(?:\.\d{1,2})?$/.test(proposed)
 const projected=valid?margin(profit.realized.revenueCents,Math.round(Number(proposed)*100)):null
 const formatMargin=(bps:number|null)=>bps===null?'Unavailable':(bps/100).toFixed(2)+'%'
 return box('Pickup payment and cost review',`
  <p>${receipt?'Recorded handover':'Historical collection'} ${when(receipt?.at??collection.at)} · <a href="${e(handoverUrl)}">${receipt?'Handover receipt':'Collection record'}</a></p>
  <p>${balance.outstandingCents>0?badge('Unpaid balance after pickup','amber')+' ':''}<strong>Current balance due ${money(balance.outstandingCents)}</strong> · <a href="${e(invoiceUrl)}#invoice-payments">Invoice ${e(invoice.number)} and payment records</a></p>
  ${profit.missing.length?`<p>${badge('Missing actual costs','amber')}</p><ul>${profit.missing.map(reason=>`<li>${e(reason)}</li>`).join('')}</ul>`:''}
  <p><a href="${e(reportUrl)}">Profitability source records</a></p>
  <dl><dt>Pretax sales after credits</dt><dd>${money(profit.realized.revenueCents)}</dd><dt>Recorded gross profit</dt><dd>${profit.realized.grossProfitCents===null?'Unavailable':money(profit.realized.grossProfitCents)}</dd><dt>Recorded margin</dt><dd>${formatMargin(profit.realized.marginBps)}</dd></dl>
  <form method="get" action="${e(jobUrl)}#pickup-review">
   <p>Include all parts, labor and other net actual costs in the proposed total. This preview uses the current invoice and is read-only.</p>
   ${field('Proposed total actual cost (USD)','pickupCost','number',proposed.slice(0,12),'required min="-99999999.99" max="99999999.99" step="0.01"')}
   <button>Preview margin</button>
  </form>
  ${projected?`<dl><dt>Projected gross profit</dt><dd>${money(projected.grossProfitCents!)}</dd><dt>Projected margin</dt><dd>${formatMargin(projected.marginBps)}</dd></dl>`:costInputs.length?'<p role="alert">Enter one USD amount with up to two decimal places.</p>':''}`,{id:'pickup-review'})
}
export function jobPage(state:any,id:string,actor:Actor,names:Names,photos:any[]=[],media:any[]=[],people:any[]=[],pickupCosts:string[]=[],inspectionLinks?:ReadonlySet<string>,localApprovals:ReadonlySet<string>=new Set()) {
 const job=rows(state,'job').find(j=>j.id===id);if(!job)return null
 const asset=rows(state,'asset').find(a=>a.id===job.assetId),invoice=rows(state,'invoice').find(q=>q.jobId===id)
 const view=repairLines(state,job),quotes=view.quotes,manager=human(actor)
 const work=partsAndLabor(state,job,actor,view)
 let bill=invoice?invoiceWork(invoice,view)
  :job.status==='invoiced'?'<p>Invoice exported. Review the recorded work above and ask the service advisor for the saved invoice.</p>'
  :job.status==='completed'?manager?'<p>Prepare the invoice from the recorded work.</p>':'<p>Repair complete. The service advisor handles the invoice.</p>'
  :job.closure?'<p>This visit closed without work.</p>':'<p>Complete the repair to prepare its invoice.</p>'
 if(manager && job.status==='completed' && !invoice) bill=taxPolicy(state,job.asset?.assetType)?bill+form('invoice.prepare','','Prepare invoice',{jobId:id,version:job.version}):'<p>Waiting for the shop tax policy.</p>'
 if(manager && invoice?.status==='draft') bill+=form('invoice.approve','<p>Approve the exact invoice prepared from recorded, authorized work.</p>','Approve invoice',{invoiceId:invoice.id,version:invoice.version,revision:invoice.revision??1})
 if(manager && invoice?.status==='approved') bill+=form('invoice.export','<p>Export once for your accounting software. Subsequent downloads use the saved file.</p>','Export invoice once',{invoiceId:invoice.id,version:invoice.version})
 if(manager&&invoice){const balance=invoiceBalance(state,invoice);bill+=`<p data-invoice-balance>Credits ${money(balance.creditedCents)} · ${balance.returnedCheckCents?'Recorded tender net of refunds, returns and account credit':'Recorded tender net of refunds and account credit'} ${money(balance.paidCents)} · <strong>Balance due ${money(balance.outstandingCents)}</strong></p><p class="muted">Recorded tender is an allocation, not proof of cleared funds. The original invoice subtotal and tax stay unchanged.</p>`}
 if(actor.role==='owner'&&invoice){
  const payments=rows(state,'payment').filter(p=>p.invoiceId===invoice.id)
  const refunds=rows(state,'refund').filter(r=>r.invoiceId===invoice.id)
  if(payments.length||refunds.length)bill+=`<h3>Payment and refund records</h3><ul class="list">${payments.map(p=>
   `<li class="plain" id="payment-${e(p.id)}"><strong>${money(p.amountCents)} · ${e(p.method)}</strong>
    <p>${e(p.reference)} · ${when(p.at)}<br>${e(p.receipt?.label??p.label)}</p></li>`).join('')}${refunds.map(r=>{
     const outcome=r.history.at(-1)
     return `<li class="plain" id="refund-${e(r.id)}"><strong>Refund · ${money(r.amountCents)} · ${e(r.redirect?.status??r.status)}</strong>
      <p>${e(outcome?.reference??outcome?.receipt?.id??'')} · ${when(outcome?.at??r.at)}<br>${e(outcome?.label??'')}</p></li>`
    }).join('')}</ul>`
 }
 if(actor.role==='owner'&&invoice&&invoice.status!=='draft')bill+=`<p><a href="/app/invoices/${e(invoice.id)}">Issue, print and email invoice copies</a></p>`
 const exp=rows(state,'export').find(x=>x.invoiceId===invoice?.id)
 if(manager && exp) bill+=`<p><a href="/api/mallet/exports/${e(exp.id)}">Download saved invoice CSV</a></p>`
 const pickup=actor.role==='owner'?pickupReview(state,job,invoice,pickupCosts):''
 const links=`<nav id="job-overview" class="visit-links" aria-label="Job sections" tabindex="-1"><a href="#work">Parts &amp; labor</a>${actor.role!=='agent'?'<a href="#crew">Crew &amp; handoff</a>':''}<a href="#invoice">Handover invoice</a><a href="#visit-history"><span>Visit history · ${when(job.startAt,undefined,'date-year')}</span></a></nav>`
 const proposals=rows(state,'proposal').filter(p=>p.jobId===id&&p.status==='pending')
 const dispatch=manager&&proposals.length?box('Prepared dispatch plans',proposals.map(p=>`<p>${e(p.preparedBy.name)}: ${e(p.reason)}</p><dl><dt>Bay</dt><dd>${e(rows(state,'calendarResource').find(r=>r.id===p.plan.bayId)?.name??p.plan.bayId)}</dd><dt>Technician</dt><dd>${e(person(names,p.plan.technicianId))}</dd><dt>Start</dt><dd>${when(p.plan.startAt)}</dd><dt>End</dt><dd>${when(p.plan.endAt)}</dd></dl>${dispatchAvailable(job,p)?form('dispatch.approve','<p>Current bay and technician availability will be checked again.</p>','Approve dispatch plan',{proposalId:p.id,version:p.version}) :!openRepair(job)?'<p>Visit closed. This proposed change was never applied.</p>':job.actuals.length?'<p>Work has started. To change leads use <a href="#crew">Crew &amp; handoff</a>.</p>':'<p>Outdated plan. Review the current booking before proposing another change.</p>'}`).join('')):''
 return {title:job.title,subtitle:`<a href="/app/assets/${e(asset?.id)}">${e(asset?.label)}</a> · ${join(asset?.identifier,asset?.customerName,job.bayId,person(names,job.technicianId))} · ${when(job.startAt,job.endAt)} ${status(job.status)}`,body:`<link rel="stylesheet" href="/app/repair-orders.css">${links}${actor.role==='owner'?`<p><a href="/app/jobs/${e(id)}/notifications">Status & pickup notices</a> · <a href="/app/jobs/${e(id)}/notifications#message-history">Message history</a></p>`:''}${assetDetails(job.asset)}${taxNotice(state,actor,job.asset?.assetType)}${actor.role!=='agent'?`<p><a href="/app/jobs/${e(id)}/media">Inspection photos & video</a></p>`:''}${manager?`<p><a href="/app/jobs/${e(id)}/intake">Condition & custody receipts</a> · <a href="/app/jobs/${e(id)}/warranty">Warranty & comeback work</a> · <a href="/app/jobs/${e(id)}/blockers">Source-cited blockers</a></p>`:''}<div class="grid repair-order"><div class="col">${quotes.length?quotes.map(q=>estimateCard(state,job,asset,q,actor,view)).join(''):estimateCard(state,job,asset,null,actor,view)}${actor.role==='owner'?serviceAgreementVisitPanel(state,job):''}${supplementForms(state,job,actor,view)}${manager?approvalLinksPanel(state,job,quotes):''}${box('Parts & labor',work,{id:'work'})}${diagnosisPanel(state,job,actor,media)}${diagnosticResultsPanel(state,job,actor)}${inspectionReportPanel(state,job,actor,media)}${timePanel(state,actor,names,job)}${inspectionPanel(state,job,actor,photos)}${qualityPanel(state,job,actor)}${mileagePanel(state,job,actor,localApprovals)}${declinedPanel(state,job,actor,people)}</div><div class="col">${manager?repairLabelPanel(state,id):''}${inspectionQuestionPanel(state,job,actor,inspectionLinks)}${flowPanel(state,job,actor)}${actor.role!=='agent'?collaborationPanel(state,job,actor,names,people,media):''}${subletPanel(state,job,actor)}${specialPartsPanel(state,job,actor)}${promisePanel(state,job,actor,names)}${dispatch}${box('Handover invoice',bill,{id:'invoice',pill:invoice?status(invoice.status):''})}${pickup}${visitHistory(state,job,names,view)}</div></div>`}
}
