import {area,box,e,field,form,hidden,money,select} from '../ui/common'
import {shopTime} from '../promise-zone'
import {dailyCloseApiPath,dailyClosePagePath,type dailyCloseReport} from './daily-close'
import type {CloseSource} from './daily-close-sources'

type Report = ReturnType<typeof dailyCloseReport>
type Totals = NonNullable<Report['preview']>['totals']

const labels:Record<CloseSource['kind'],string>={
 'invoice-payment':'Invoice tender','deposit-receipt':'Deposit received','invoice-refund':'Invoice refund',
 'deposit-refund':'Deposit refund','deposit-allocation':'Deposit applied','account-credit-allocation':'Account credit applied',
 'stock-variance':'Approved stock variance','core-return':'Core received',
 'customer-core-credit':'Customer core credit','supplier-core-credit':'Supplier core credit','supplier-return-credit':'Supplier return credit'
}
const methods:Record<string,string>={cash:'Cash',check:'Paper check',other:'Other manual tender',stripe:'Stripe','customer-credit':'Customer credit'}
const methodLabel=(method:string)=>Object.hasOwn(methods,method)?methods[method]:method
const id=encodeURIComponent

function sourceLabel(source:CloseSource) {
 if(source.kind==='stock-variance')return `${labels[source.kind]} · ${source.sku} · ${source.bin} · ${source.varianceMilli/1000}`
 const method='method' in source?' · '+methodLabel(source.method):''
 const amount='amountCents' in source?' · '+money(source.amountCents):''
 return labels[source.kind]+method+amount
}

function sourceRow(source:CloseSource,zone:string) {
 const repairAnchor=source.recordKind==='payment'||source.recordKind==='refund'?'#'+source.recordKind+'-'+id(source.recordId):''
 const repair=source.jobId?`<a href="/app/jobs/${id(source.jobId)}${repairAnchor}">${repairAnchor?'Repair ledger':'Repair order'}</a>`:''
 const depositAnchor=source.kind==='deposit-refund'?source.key:'deposit-'+(source.depositId??source.recordId)
 const deposit=source.accountId?`<a href="/app/deposits?accountId=${id(source.accountId)}#${id(depositAnchor)}">Deposit history</a>`:''
 const stock=source.kind==='stock-variance'?`<a href="/app/inventory#count-${id(source.recordId)}">Stock count</a>`:''
 const core=source.coreId?`<a href="/app/inventory/cores#core-${id(source.coreId)}">Core record</a>`:''
 const rma='rmaId' in source&&source.rmaId?`<a href="/app/inventory/returns#rma-${id(source.rmaId)}">Supplier return</a>`:''
 const links=[repair,deposit,stock,core,rma].filter(Boolean).join(' · ')
 const counts=source.kind==='stock-variance'
  ?`<br>Expected ${e(source.expectedMilli/1000)} · Counted ${e(source.countedMilli/1000)} · Movement ${e(source.movementId)}`:''
 return `<strong>${e(sourceLabel(source))}</strong><p>${e(shopTime(source.at,zone))} · ${links}</p>
  <p>Source ${e(source.key)}${counts}${source.invoiceId?' · Invoice '+e(source.invoiceId):''}${source.paymentId?' · Original payment '+e(source.paymentId):''}${source.depositId?' · Original deposit '+e(source.depositId):''}</p>`
}

function summary(totals:Totals) {
 const tenders=totals.tenderByMethod.map(t=>`<li class="plain"><strong>${e(methodLabel(t.method))} · ${money(t.netTenderCents)} net</strong>
  <p>${t.paymentCount} invoice payments · ${money(t.paymentCents)}<br>
  ${t.depositCount} deposits received · ${money(t.depositCents)}<br>
  ${t.refundCount} refunds · ${money(t.refundCents)}</p></li>`).join('')
 const counts=totals.stockVariances.map(v=>`<li>${e(v.sku)} · ${e(v.bin)} · ${e(v.varianceMilli/1000)} across ${e(v.count)} approved counts</li>`).join('')
 return box('Recorded tender',`<p>Invoice payments ${money(totals.paymentCents)} + deposits received ${money(totals.depositCents)} − refunds ${money(totals.refundCents)} = <strong>${money(totals.netTenderCents)} net</strong></p>
  <ul class="list">${tenders||'<li>No tender activity this day.</li>'}</ul>
  <p>Applied to invoices · ${money(totals.allocatedDepositCents)} from prior or same-day deposits · ${money(totals.allocatedAccountCreditCents)} from account credit. These allocations are excluded from tender received.</p>
  <p>Tender totals reflect shop records. Drawer counts, bank deposits and processor payouts require separate reconciliation.</p>`)
 +box('Inventory and credits',`<h3>Approved stock variances</h3><ul>${counts||'<li>No approved counts this day.</li>'}</ul>
  <p>Core returns ${totals.coreReturnCount} · Customer core credits ${money(totals.customerCoreCreditCents)} · Supplier core credits ${money(totals.supplierCoreCreditCents)} · Other supplier return credits ${money(totals.supplierReturnCreditCents)}</p>
  <p>Credits are tracked separately from refunds and tender.</p>`)
}

function correctionPanel(report:Report) {
 const lookup=`<form method="get" action="${dailyClosePagePath}">${hidden('day',report.day)}${field('Source recorded on','sourceDay','date',report.sourceDay,'required')}<button>Find source records</button></form>`
 const record=report.correctionOptions.length?form('dailyClose.correct',
  select('Source record','sourceKey',[['','Choose a source record'],...report.correctionOptions.map(source=>[source.key,sourceLabel(source)+' · '+source.key] as [string,string])])
   +area('Why this belongs with the issued close','reason','','required maxlength="500"'),
  'Record correction',{day:report.day}):'<p>No available sources recorded on this date.</p>'
 const history=report.corrections.map(correction=>`<li class="plain"><p>${e(correction.reason)} · ${e(correction.by.name)} · ${e(shopTime(correction.at,report.timeZone))}</p>
  ${sourceRow(correction.source,report.timeZone)}</li>`).join('')
 return box('Corrections',`<p>Link a source recorded after issuance to this day. The source keeps its recording date. The issued totals and download stay fixed.</p>
  ${lookup}${record}<ul class="list">${history||'<li>No corrections recorded.</li>'}</ul>`,{id:'close-corrections'})
}

export function dailyClosePage(report:Report) {
 const {day,issued,preview,timeZone}=report,data=issued??preview!
 const picker=`<form method="get" action="${dailyClosePagePath}">${field('Shop day','day','date',day,'required')}<button>Show day</button></form>`
 const issue=issued
  ?`<p>Issued ${e(shopTime(issued.issuedAt,timeZone))} by ${e(issued.issuedBy.name)}</p>
    <p><a href="${dailyCloseApiPath}/snapshot?${e(new URLSearchParams({day}).toString())}">Download issued snapshot (JSON)</a></p>`
  :day<=report.today
   ?form('dailyClose.issue','<p>Review the totals and source records before issuing this day. Sources included in a previous snapshot stay with that close.</p>','Issue daily close',{day,version:report.version,confirm:'issue-close'})
   :'<p>This day can be issued once it begins in the shop timezone.</p>'
 const sources=data.sources.map(source=>`<li class="plain">${sourceRow(source,timeZone)}</li>`).join('')
 return '<div class="narrow">'+box('Shop day',picker+`<p>Shop timezone · ${e(timeZone)}</p>`)
  +summary(data.totals)
  +box('Source records',`<ul class="list">${sources||'<li>No source records for this day.</li>'}</ul>`)
  +box(issued?'Issued close':'Issue this shop day',issue)
  +(issued?correctionPanel(report):'')+'</div>'
}
