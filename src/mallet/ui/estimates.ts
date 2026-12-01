import {customerBillingSnapshot} from '../customers'
import {taxPolicy} from '../tax'
import {rateProfileFields} from './rate-profiles'
import {e,field,area,select,form,box,rows,status,money,join,when} from './common'
import {human,type Actor} from '../auth'
import {taxSummary,invoiceTotals,lineTax} from './tax'
import {authorizedCap,jobEstimates,supersededSubstitute} from '../supplement-scope'
import {assetType} from '../asset-types'
import {fail} from '../model'
import {shopLocation,tireStock} from '../stock-trace'
const estimateFields=(state:any,job:any)=>`<div class="fields">${field('Part description','partDescription','text','','required placeholder="Engine oil 5W-30"')}${field('Part quantity','partQuantity','number','1','required min="0.001" step="0.001"')}${field('Part unit price (before tax)','partPrice','number','','required min="0" step="0.01"')}${field('Labor description','laborDescription','text','','required placeholder="Oil service"')}${field('Labor hours','laborQuantity','number','1','required min="0.001" step="0.001"')}${field('Labor rate (per hour, before tax)','laborPrice','number','','required min="0" step="0.01"')}</div>${rateProfileFields(state)}<details><summary>Cost, discounts and fee</summary><div class="fields">${field('Part unit cost (USD)','partCost','number','','min="0" step="0.01"')}${field('Discount per part unit (USD)','partDiscount','number','','min="0" step="0.01"')}${field('Discount per labor hour (USD)','laborDiscount','number','','min="0" step="0.01"')}${field('Fee description','feeDescription')}${field('Fee before tax (USD)','feePrice','number','','min="0" step="0.01"')}${select('Fee tax treatment','feeTaxable',[['no','Not taxable'],['yes','Taxable at shop rate']])}</div><p>Discounts reduce each unit price before extension and tax. Record a fee as an authorized actual before invoicing it.</p></details>${area('Notes','notes')}<p class="muted">${taxSummary(state,job.asset?.assetType)} Agents can prepare up to 100 custom lines through the command API.</p>`

export function tireQuoteFields(stock:ReturnType<typeof tireStock>,rev?:any) {
 const previous=rev?.tireQuote,placard=previous?.placard
 const source=(item:typeof stock[number])=>JSON.stringify({itemId:item.id,itemVersion:item.version})
 const selected=stock.find(item=>item.id===previous?.itemId)
 const choices=stock.map(item=>{
  const {size,loadIndex,speedRating}=item.tireFitment
  return [source(item),`${item.sku} · ${item.name} · ${size} ${loadIndex}${speedRating} · ${item.available} available · ${money(item.sellCents)} each`] as [string,string]
 })
 const [part,labor,fee]=previous?rev.lines:[]
 return `<p>Use the vehicle placard. This quote uses unreserved stock in this shop and does not reserve it.</p><div class="fields">${field('Placard tire size','placardSize','text',placard?.size,'required placeholder="225/45R17" maxlength="32"')}${field('Minimum load index','placardLoadIndex','number',placard?.loadIndex,'required min="0" max="279" step="1"')}${field('Minimum speed rating','placardSpeedRating','text',placard?.speedRating,'required placeholder="H" maxlength="3"')}${select('Tire from shop stock','tireStockSource',[['','Choose a tire'],...choices],selected?source(selected):'',true)}${field('Tire count','tireQuantity','number',part?.quantity??4,'required min="1" step="1"')}${field('Installation per tire (USD)','tireInstallUsd','number',labor?labor.unitCents/100:'','required min="0" step="0.01"')}${field('Disposal per tire (USD)','tireDisposalUsd','number',fee?fee.unitCents/100:'','required min="0" step="0.01"')}${select('Disposal tax treatment','tireDisposalTaxable',[['','Choose tax treatment'],['no','Not taxable'],['yes','Taxable at shop rate']],fee?(fee.taxable?'yes':'no'):'',true)}</div>${area('Notes','notes',previous?rev.notes:'')}`
}

export function tireQuoteFormInput(input:any) {
 let source:any
 try { source=JSON.parse(input.tireStockSource) } catch { fail('INPUT','Choose a tire from shop stock.',null,400) }
 const number=(value:unknown)=>typeof value==='string'&&value.trim()?Number(value):NaN
 input.tireQuote={
  itemId:source?.itemId,itemVersion:source?.itemVersion,
  placard:{size:input.placardSize,loadIndex:number(input.placardLoadIndex),speedRating:input.placardSpeedRating},
  quantity:number(input.tireQuantity),installCents:Math.round(number(input.tireInstallUsd)*100),disposalCents:Math.round(number(input.tireDisposalUsd)*100),
  disposalTaxable:input.tireDisposalTaxable==='yes'?true:input.tireDisposalTaxable==='no'?false:undefined,
 }
}

function tireQuoteForm(state:any,job:any,estimate:any,rev:any) {
 const stock=tireStock(state,shopLocation(job))
 const values=estimate?{jobId:job.id,estimateId:estimate.id,version:estimate.version,revision:rev.n}:{jobId:job.id,version:job.version}
 const content=stock.length?form(estimate?'estimate.revise':'estimate.prepare',tireQuoteFields(stock,rev),'Save tire quote',values):'<p>No tire SKUs with available stock. <a href="/app/inventory/trace">Maintain tire fitment and pricing in the stock catalog</a>.</p>'
 const label=rev?.tireQuote?'Revise tire quote':estimate?'Replace estimate lines with a tire quote':'Quote tires from shop stock'
 return `<details><summary>${label}</summary>${content}</details>`
}

export function tireQuoteSummary(rev:any) {
 const placard=rev?.tireQuote?.placard
 return placard?`<p>Vehicle placard: ${e(placard.size)} · Minimum load index ${e(placard.loadIndex)} · Minimum speed rating ${e(placard.speedRating)}</p>`:''
}
// Attribution belongs to the saved exact revision, including its separate person decision.
function estimateAttribution(rev:any) {
 if(!rev?.preparedBy)return ''
 return `<div data-estimate-attribution><p>Prepared by ${e(rev.preparedBy.name)} · ${when(rev.preparedAt)}</p>${rev.approval?`<p>Approved by ${e(rev.approval.by.name)} · ${when(rev.approval.at)}</p>`:''}</div>`
}
export function estimateCard(state:any,job:any,asset:any,estimate:any,actor:Actor) {
 const billing=rows(state,'customerAccount').length?customerBillingSnapshot(state,asset):null,account=billing?.kind==='fleet'?rows(state,'customerAccount').find(a=>a.id===billing.accountId):null
 const fleetFields=account?`<p>Fleet repair authority must be reviewed by the current owner. Driver drop-off does not authorize repairs.</p>${select('Fleet allowed authorizer','authorizerId',[[billing?.authorizer?.id??'',billing?.authorizer?.name??'No allowed authorizer']])}${field('Fleet account revision','accountVersion','number',account.version,'required readonly')}${field('Fleet purchase order','po','text','','required')}${area('Fleet approval evidence','fleetEvidence','','required maxlength="2000"')}`:''
 const id=job.id,rev=estimate?.revisions.at(-1),lines=rev?.lines??[],manager=human(actor)
 const choice=(l:any)=>!estimate?.authorisation?'<span class="choice">Waiting</span>':estimate.authorisation.lineIds.includes(l.id)?'<span class="choice yes"><span class="tick" aria-hidden="true"></span>Authorized</span>':'<span class="choice no"><span class="tick" aria-hidden="true"></span>Declined</span>'
 const citations=new Map<string,any>()
 for(const finding of rev?.inspectionSource?.findings??[])for(const lineId of finding.lineIds)citations.set(lineId,finding)
 const table=lines.length?`<div class="scroll"><table><thead><tr><th>Item</th><th class="num">Quantity</th><th class="num">Unit (before tax)</th><th>Customer choice</th></tr></thead><tbody>${lines.map((l:any)=>`<tr><td>${e(l.description)}<small>${e(l.kind)} · ${lineTax(l)}${l.replaces?` · replaces ${e(l.replaces.quantityMilli/1000)} unworked from revision ${e(l.replaces.revision)}`:''}</small>${findingCitation(id,citations.get(l.id))}</td><td class="num" data-label="Quantity">${e(l.quantity)}</td><td class="num" data-label="Unit (before tax)">${money(l.unitCents-(l.unitDiscountCents??0))}${l.unitDiscountCents?`<small>${money(l.unitCents)} less ${money(l.unitDiscountCents)} per unit</small>`:''}${l.costCents!==undefined?`<small>Unit cost ${money(l.costCents)}</small>`:''}</td><td data-label="Customer choice">${choice(l)}</td></tr>`).join('')}</tbody></table></div>`:''
 let estimateBody=estimate?`<p class="sub">Revision ${e(rev?.n??rev?.revision)} · ${money(rev?.totals?.totalCents??rev?.totalCents)}</p>${rev.rateProfile?`<p>Rate profile: ${e(rev.rateProfile.snapshot.name)} · ${e(rev.rateProfile.snapshot.kind)} · revision ${e(rev.rateProfile.revision)} · ${money(rev.rateProfile.snapshot.laborRateCents)}/hour</p>`:''}${estimateAttribution(rev)}${tireQuoteSummary(rev)}${table}${pricingEvidence(rev)}${invoiceTotals(rev.totals)}${estimate.authorisation?`<p class="total-line"><strong>Authorized total: ${money(estimate.authorisation.totals.totalCents)}</strong> including tax.</p>`:''}`:'<p>No estimate prepared.</p>'
 if(rev?.fleetReview&&!estimate.authorisation)estimateBody+=`<p role="status">${e(rev.fleetReview.reason)}${estimate.status==='draft'?' Earlier approval was voided; this revision needs fresh approval and customer authorization.':''}</p>`
 const superseded=estimate&&supersededSubstitute(state,estimate)
 if(superseded)estimateBody+='<p>This substitute estimate has been superseded. Review the current backorder.</p>'
 if(manager&&!superseded&&!['completed','invoiced'].includes(job.status)) {
  const canPrice=taxPolicy(state,job.asset?.assetType)
  if(!estimate&&canPrice) estimateBody+=form('estimate.prepare',estimateFields(state,job),'Prepare estimate',{jobId:id,version:job.version})
  if(estimate?.status==='draft') estimateBody+=form('estimate.approve','<p>Approve this exact revision and price before sharing it with the customer.</p>','Approve estimate',{estimateId:estimate.id,version:estimate.version,revision:rev.n})
  if(estimate?.status==='approved') estimateBody+=form('estimate.markSent',`<p><a href="/app/estimates/${e(estimate.id)}/print" target="_blank">Open printable estimate</a> to share or print for the customer. This records the handoff, without sending an email.</p><label>Shared by<select name="channel"><option>printed</option><option>email</option><option>in person</option><option>phone</option></select></label>${field('Handoff note','note')}`,'Record estimate shared',{estimateId:estimate.id,version:estimate.version,revision:rev.n})
  if(estimate?.status==='sent') estimateBody+=form('estimate.authorise',`<p>Select exactly the lines the customer authorizes. Unselected lines are declined; select none if all work is declined.</p><div class="checks">${lines.map((l:any)=>`<label class="check"><input type="checkbox" name="lineIds" value="${e(l.id)}"> ${e(l.description)} · ${money(l.unitCents-(l.unitDiscountCents??0))} × ${e(l.quantity)}</label>`).join('')}</div>${fleetFields}${field('Customer who authorized','customerName','text',asset?.customerName,'required')}<label>Authorization method<select name="method"><option>in person</option><option>phone</option><option>email reply</option><option>signed</option><option>other</option></select></label>${area('Authorization evidence / reference','evidence','','required')}`,'Record customer authorization',{estimateId:estimate.id,version:estimate.version,revision:rev.n})
  if(canPrice&&!estimate?.substituteFor&&['draft','approved','sent'].includes(estimate?.status)) estimateBody+=`<details><summary>Prepare a revised estimate</summary>${form('estimate.revise',estimateFields(state,job),'Prepare new revision',{estimateId:estimate.id,version:estimate.version,revision:rev.n})}</details>`
  if(canPrice&&!estimate?.substituteFor&&['booked','working'].includes(job.status)&&assetType(job.asset)==='vehicle'&&(!estimate||['draft','approved','sent'].includes(estimate.status))) estimateBody+=tireQuoteForm(state,job,estimate,rev)
 }
 if(estimate?.sent?.length)estimateBody+=`<h3>Recorded manual handoffs</h3><ul class="list">${estimate.sent.map((handoff:any)=>`<li class="plain"><p>Revision ${e(handoff.revision)} · ${e(handoff.method)} · ${e(handoff.recordedBy.name)} · ${when(handoff.at)}</p><p>${e(handoff.note)}</p><p>Manual handoff only; delivery is not confirmed.</p></li>`).join('')}</ul>`
 if(estimate?.authorisation)estimateBody+=`<p>Customer decision: ${e(estimate.authorisation.customerName)} · ${when(estimate.authorisation.at)} · ${e(estimate.authorisation.method)}</p><p>${e(estimate.authorisation.evidence)}</p>${estimate.authorisation.fleet?`<p>Fleet PO ${e(estimate.authorisation.fleet.po)} · ${e(estimate.authorisation.fleet.authorizer.name)} · ${e(estimate.authorisation.fleet.label)}</p>`:''}`
 return box(estimate?.supplementOf?`Supplement ${estimate.sequence} · incremental scope`:'Estimate & customer authorization',`${estimate?.supplementOf?`<p>${e(estimate.reason)}</p><p>Separate customer decision. Prior work and decisions stay unchanged.</p>`:''}${estimateBody}`,{pill:estimate?status(estimate.status):''})
}
export function supplementForms(state:any,job:any,actor:Actor) {
 const quotes=jobEstimates(state,job),root=quotes[0]
 if(!human(actor)||!root?.authorisation||!taxPolicy(state,job.asset?.assetType)||!['booked','working'].includes(job.status))return ''
 const available=quotes.flatMap(q=>{const rev=q.revisions.at(-1);return rev.lines.filter((l:any)=>q.authorisation?.lineIds.includes(l.id)).map((l:any)=>({q,rev,l,remaining:authorizedCap(state,q,l)-(job.actuals??[]).filter((a:any)=>a.estimateId===q.id&&a.revision===rev.n&&a.lineId===l.id).reduce((n:number,a:any)=>n+a.quantityMilli,0)}))}).filter(x=>x.remaining>0)
 const choices=available.map(({q,rev,l,remaining})=>[JSON.stringify({estimateId:q.id,revision:rev.n,lineId:l.id,kind:l.kind,description:l.description,feeTaxable:l.taxable}),`${q.supplementOf?'Supplement '+q.sequence:'Original'} · ${l.description} · ${remaining/1000} unworked at ${money(l.unitCents-(l.unitDiscountCents??0))}`] as [string,string])
 return box('Additional scope on this repair',`<details><summary>Prepare an incremental supplement</summary>${form('estimate.prepare',`${area('Why this supplement is needed','reason','','required')}${estimateFields(state,job)}`,'Prepare supplement',{jobId:job.id,version:job.version,supplement:'yes'})}</details>${choices.length?`<details><summary>Change the price of unworked authorized scope</summary>${form('estimate.prepare',`${select('Authorized scope to reprice','replacementSource',choices)}${field('Unworked quantity to replace','replacementQuantity','number','1','required min="0.001" step="0.001"')}${field('New unit price (USD before tax)','replacementPrice','number','','required min="0" step="0.01"')}${area('Why this price change is needed','reason','','required')}<p>The earlier price remains authorized until the customer accepts this separate replacement. Completed quantities keep their recorded price and tax. The new quantity uses current shop tax settings.</p>`,'Prepare price-change supplement',{jobId:job.id,version:job.version,supplement:'yes'})}</details>`:''}`)
}

function findingCitation(jobId:string,finding:any) {
 if(!finding)return ''
 const {result}=finding,{measurement,photo}=result
 return `<small>${e(result.item.label)} · ${e(result.outcome)} · ${e(measurement.name)} ${e(measurement.value)} ${e(measurement.unit)}<br><a href="/app/jobs/${e(jobId)}/media/view/${e(photo.id)}">View finding photo</a></small>`
}

function pricingLines(lines:any[],pricing:any[]) {
 return `<ul>${pricing.map((p:any,index:number)=>p?`<li>${e(lines[index].description)}: base ${money(p.costCents)} · ${e(p.matrix.snapshot.name)} revision ${e(p.matrix.revision)} · band ${e(p.bandIndex+1)} · ${e(p.matrix.snapshot.bands[p.bandIndex].markupBps/100)}% markup · half-up ${money(p.markedCents)} · increment ${e(p.matrix.snapshot.roundingCents)} cents → ${money(p.roundedCents)} · minimum ${money(p.matrix.snapshot.minimumCents)} · calculated ${money(p.calculatedCents)}${p.override?` · Override ${money(p.override.unitCents)}: ${e(p.override.reason)} · ${e(p.override.by.name)} · ${when(p.override.at)}`:''}</li>`:`<li>${e(lines[index].description)}: fixed price ${money(lines[index].unitCents)}</li>`).join('')}</ul>`
}

function pricingEvidence(rev:any) {
 const source=rev.inspectionSource
 if(source?.findings){
  const lines=new Map<string,any>(rev.lines.map((line:any)=>[line.id,line]))
  const warnings=[
   ...source.unmapped.map((finding:any)=>`<li>Unmapped finding · ${e(finding.label)}. No service package was priced for this finding.</li>`),
   ...source.overlappingLabor.map((operation:any)=>`<li>Possible overlapping labor · ${e(operation.label)} (${operation.lineIds.map((id:string)=>e(lines.get(id)?.description)).join(', ')}). Review the hours before approval.</li>`),
  ]
  const packages=source.findings.filter((finding:any)=>finding.pricedRecipe).map((finding:any)=>`<p>${e(finding.result.item.label)} · ${e(finding.pricedRecipe.snapshot.name)} · revision ${e(finding.pricedRecipe.revision)}</p>${pricingLines(finding.lineIds.map((id:string)=>lines.get(id)),finding.pricing)}`).join('')
  return `${warnings.length?`<h3>Findings and labor to review</h3><ul>${warnings.join('')}</ul>`:''}<details><summary>Saved service pricing calculations</summary>${packages}</details>`
 }
 if(!source?.pricing)return ''
 return `<details><summary>Saved service pricing calculation</summary><p>Package ${e(source.pricedRecipe.snapshot.name)} · revision ${e(source.pricedRecipe.revision)}</p>${pricingLines(rev.lines,source.pricing)}${source.packageInspection?`<p>Package inspection: ${e(source.packageInspection.template.snapshot.name)} revision ${e(source.packageInspection.template.revision)}</p>`:''}</details>`
}
