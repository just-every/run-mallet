import {customerBillingSnapshot} from '../customers'
import {taxPolicy} from '../tax'
import {rateProfileFields} from './rate-profiles'
import {e,field,area,select,form,box,rows,status,badge,money,when} from './common'
import {human,type Actor} from '../auth'
import {taxSummary,invoiceTotals,lineTax} from './tax'
import {earlierRevisions,printPath,revisionAnchor,revisionStatus} from './estimate-history'
import {estimateName,lineAnchor,lineLabel,lineLink,openRepair,quantityText,repairLines,unitPrice,type EstimateLine,type RepairLines,type WorkLine} from './repair-lines'
import type {Row,State} from '../model'
import {profile} from '../profile'
import branding from '../../branding.json'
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
function replacement(line: EstimateLine, view: RepairLines, outcome: 'accepted' | 'declined' | 'proposed' | 'historical', print = false) {
  if (!line.replaces) return ''
  const source = view.find(line.replaces)
  if (!source) return 'Replacement source unavailable. Check the earlier estimate.'
  const quantity = quantityText(line, line.replaces.quantityMilli)
  const from = `${quantity} of ${e(source.line.description)} at ${unitPrice(source.line)} on ${print ? e(lineLabel(source)) : lineLink(source)}`
  if (outcome === 'accepted') return `Replaces ${from}.`
  if (outcome === 'declined') return `Declined replacement for ${from}. The earlier decision stands.`
  if (outcome === 'historical') return `Previous proposal for ${from}. No quantity transferred.`
  if (source.replaceable < line.replaces.quantityMilli) {
    return `Proposed replacement for ${from}. Only ${quantityText(line, source.replaceable)} available to replace. Review the source and revise before accepting this line.`
  }
  return `Would replace ${from} only if authorized. Work already recorded keeps its price.`
}

function progress(item: WorkLine, open: boolean) {
  if (!item.authorized) return ''
  const {line, recorded, remaining, replacements, hold} = item
  const text = [`${quantityText(line, recorded)} recorded`]
  for (const target of replacements) text.push(`${quantityText(line, target.line.quantityMilli)} moved to ${lineLink(target)}`)
  if (remaining) {
    text.push(`${quantityText(line, remaining)} ${open ? 'remaining' : 'unused'}`)
    if (open && hold) text.push(hold === 'PART_NOT_RECEIVED' ? 'Waiting for physical receipt' : 'Waiting for return from outside service')
  }
  return `<small>${text.join(' · ')}</small>`
}

export function printableEstimate(state: State, estimate: Row, revision = estimate.revisions.at(-1).n) {
  const job = rows(state,'job').find(j => j.id === estimate.jobId)
  const rev = estimate.revisions.find((r: Row) => r.n === revision)
  if (!job || !rev) return null
  const view = repairLines(state,job)
  const newer = estimate.revisions.at(-1).n !== rev.n
  const superseded = newer || view.superseded.has(estimate.id)
  const decision = estimate.authorisation?.revision === rev.n ? estimate.authorisation : null
  const final = !openRepair(job)
  const needsReview = !decision && rev.lines.some((line: EstimateLine) =>
    line.replaces && (view.find(line.replaces)?.replaceable ?? 0) < line.replaces.quantityMilli
  )
  const guidance = superseded ? `Superseded${newer ? ' by revision '+e(estimate.revisions.at(-1).n) : ' substitute'}. For reference only. No work is authorized by this copy.`
    : decision ? `Decision recorded for revision ${e(rev.n)}. Authorized total ${money(decision.totals.totalCents)} including tax.`
    : final ? 'Visit closed without a decision on this estimate. For reference only.'
    : needsReview ? 'Replacement quantity needs shop review. Check the earlier work before a new decision.'
    : !rev.approval ? 'Draft for shop review. No work authorized.'
    : 'Tell the shop exactly which lines you authorize. The shop records your decision and its evidence against this revision.'
  return `<section class="card print-sheet">
    ${profile.customerEstimate ? `<p><strong>${e(branding.name)}</strong></p><p>${e(profile.customerEstimate.introduction)}</p>` : ''}
    <p>${e(job.asset?.label)} · ${e(job.title)} · ${when(job.startAt,undefined,'date-year')}</p>
    <p class="sub">${e(estimateName(estimate))} · Revision ${e(rev.n)} · ${superseded ? badge('Superseded','amber') : status(estimate.status)}</p>
    <p><strong>${guidance}</strong></p>
    ${estimate.supplementOf ? `<p>${e(estimate.reason)}</p><p>This estimate covers only the lines below. Earlier work keeps its recorded price.</p>` : ''}
    ${tireQuoteSummary(rev)}
    <ul class="list">${rev.lines.map((line: EstimateLine, index: number) => {
      const approved = decision?.lineIds.includes(line.id)
      const change = replacement(line,view,decision ? approved ? 'accepted' : 'declined' : superseded || final ? 'historical' : 'proposed',true)
      const later = approved ? view.items(estimate)[index].replacements : []
      return `<li class="plain"><span class="row-name">${index + 1}. ${e(line.description)}${decision ? approved ? ' · Authorized' : ' · Declined' : ''}</span>
        <span class="row-meta">${e(line.kind)} · ${e(line.quantity)} × ${unitPrice(line)} before tax · ${lineTax(line)} · ${money(line.totalCents)} with tax</span>
        ${change ? `<span>${change}</span>` : ''}
        ${later.map(item => `<span>${quantityText(line,item.line.quantityMilli)} later moved to ${e(lineLabel(item))}.</span>`).join('')}</li>`
    }).join('')}</ul>${invoiceTotals(rev.totals)}
  </section>`
}

function replacementSource(source: WorkLine, proposed?: EstimateLine) {
  const line = proposed ?? source.line
  return JSON.stringify({
    estimateId: source.estimate.id, revision: source.revision, lineId: source.line.id,
    kind: line.kind, description: line.description, feeTaxable: line.taxable, replacementId: proposed?.id,
  })
}

// A price-only revision must retain the exact source. The general part and labor
// form would turn the replacement into additional scope and restore both charges.
function reviseReplacement(view: RepairLines, rev: Row, values: Record<string,unknown>) {
  const [line] = rev.lines as EstimateLine[]
  if (rev.lines.length !== 1 || !line.replaces || line.unitDiscountCents || line.costCents !== undefined || line.pierItemId || rev.rateProfile) {
    return '<p>This revision contains linked replacements. Keep each source reference when revising the complete set of lines through the command API.</p>'
  }
  const source = view.find(line.replaces)
  if (!source?.replaceable) return '<p>No quantity is available to replace. Check the recorded work, other decisions and outstanding orders.</p>'
  const max = source.replaceable / 1000
  const body = `<p>Change only the unworked quantity or price of ${e(line.description)}. Source · ${lineLink(source)} · ${quantityText(line, source.replaceable)} available.</p>`
    + field('Unworked quantity to replace','replacementQuantity','number',Math.min(line.quantity,max),`required min="0.001" max="${max}" step="0.001"`)
    + field('New unit price (USD before tax)','replacementPrice','number',line.unitCents / 100,'required min="0" step="0.01"')
    + area('Notes','notes',rev.notes)
  return form('estimate.revise',body,'Prepare new revision',{...values,replacementSource:replacementSource(source,line)})
}

export function estimateCard(state:any,job:any,asset:any,estimate:any,actor:Actor,view=repairLines(state,job)) {
 const billing=rows(state,'customerAccount').length?customerBillingSnapshot(state,asset):null,account=billing?.kind==='fleet'?rows(state,'customerAccount').find(a=>a.id===billing.accountId):null
 const fleetFields=account?`<p>Fleet repair authority must be reviewed by the current owner. Driver drop-off does not authorize repairs.</p>${select('Fleet allowed authorizer','authorizerId',[[billing?.authorizer?.id??'',billing?.authorizer?.name??'No allowed authorizer']])}${field('Fleet account revision','accountVersion','number',account.version,'required readonly')}${field('Fleet purchase order','po','text','','required')}${area('Fleet approval evidence','fleetEvidence','','required maxlength="2000"')}`:''
 const id=job.id,rev=estimate?.revisions.at(-1),lines=rev?.lines??[],manager=human(actor)
 const open=openRepair(job),superseded=estimate&&view.superseded.has(estimate.id)
 const decided=estimate?.authorisation?.revision===rev?.n&&estimate?.authorisation
 const choice=(item:WorkLine)=>!decided
  ? `<span class="choice">${superseded?'Superseded':open?'Waiting':'No decision'}</span>`
  : item.authorized?'<span class="choice yes"><span class="tick" aria-hidden="true"></span>Authorized</span>':'<span class="choice no"><span class="tick" aria-hidden="true"></span>Declined</span>'
 const citations=new Map<string,any>()
 for(const finding of rev?.inspectionSource?.findings??[])for(const lineId of finding.lineIds)citations.set(lineId,finding)
 const table=lines.length?`<div class="scroll"><table>
  <thead><tr><th>Item</th><th class="num">Quantity</th><th class="num">Unit (before tax)</th><th>Customer choice</th></tr></thead>
  <tbody>${view.items(estimate).map(item=>{
    const l=item.line
    const change=replacement(l,view,decided?item.authorized?'accepted':'declined':superseded||!open?'historical':'proposed')
    return `<tr id="${e(lineAnchor(item))}"><td>${item.number}. ${e(l.description)}
      <small>${e(l.kind)} · ${lineTax(l)} · ${money(l.totalCents)} with tax</small>
      ${change?`<small>${change}</small>`:''}${progress(item,open)}${findingCitation(id,citations.get(l.id))}</td>
      <td class="num" data-label="Quantity">${e(l.quantity)}</td>
      <td class="num" data-label="Unit (before tax)">${unitPrice(l)}${l.unitDiscountCents?`<small>${money(l.unitCents)} less ${money(l.unitDiscountCents)} per unit</small>`:''}${l.costCents!==undefined?`<small>Unit cost ${money(l.costCents)}</small>`:''}</td>
      <td data-label="Customer choice">${choice(item)}</td></tr>`
  }).join('')}</tbody></table></div>`:''
 const stage=!estimate?'':superseded?'Superseded substitute. For reference only. Review the current backorder.'
  :decided?`Customer decision on revision ${e(rev.n)} · ${decided.lineIds.length} of ${lines.length} ${lines.length===1?'line':'lines'} authorized.`
  :!open?'Visit closed without a decision on this estimate. No work authorized.'
  :estimate.status==='draft'?'Needs shop approval before sharing. No customer decision yet.'
  :estimate.status==='approved'?'Shop approved. Record the handoff before recording a customer decision.'
  :'Shared for a customer decision. No work authorized on this revision yet.'
 const print=estimate?`<a href="${e(printPath(estimate,rev.n))}" target="_blank">Open printable estimate</a>`:''
 let estimateBody=estimate?`<p class="sub">Revision ${e(rev.n)} · ${money(rev.totals.totalCents)}</p>
  <p>${stage}</p>${earlierRevisions(estimate,view)}
  ${rev.notes?`<p>Revision ${e(rev.n)} notes · ${e(rev.notes)}</p>`:''}
  ${rev.rateProfile?`<p>Rate profile: ${e(rev.rateProfile.snapshot.name)} · ${e(rev.rateProfile.snapshot.kind)} · revision ${e(rev.rateProfile.revision)} · ${money(rev.rateProfile.snapshot.laborRateCents)}/hour</p>`:''}
  ${estimateAttribution(rev)}${tireQuoteSummary(rev)}
  ${estimate.revisions.length>1?`<div class="visit-links" id="${e(revisionAnchor(estimate,rev.n))}" tabindex="-1"><h3>Revision ${e(rev.n)} (${revisionStatus(estimate,rev.n,view)})</h3><a href="#visit-history">Visit history</a></div>`:''}
  ${table}${pricingEvidence(rev)}${invoiceTotals(rev.totals)}
  ${decided?`<p class="total-line"><strong>Authorized total: ${money(decided.totals.totalCents)}</strong> including tax.${view.quotes.length>1?' This decision only. The invoice uses recorded quantities.':''}</p>`:''}`:'<p>No estimate prepared.</p>'
 if(rev?.fleetReview&&!estimate.authorisation)estimateBody+=`<p role="status">${e(rev.fleetReview.reason)}${estimate.status==='draft'?' Earlier approval was voided; this revision needs fresh approval and customer authorization.':''}</p>`
 if(estimate&&manager&&(superseded||!open||estimate.status!=='approved'))estimateBody+=`<p>${print}</p>`
 if(manager&&!superseded&&open) {
  const canPrice=taxPolicy(state,job.asset?.assetType)
  if(!estimate&&canPrice) estimateBody+=form('estimate.prepare',estimateFields(state,job),'Prepare estimate',{jobId:id,version:job.version})
  if(estimate?.status==='draft') estimateBody+=form('estimate.approve','<p>Approve this exact revision and price before sharing it with the customer.</p>','Approve estimate',{estimateId:estimate.id,version:estimate.version,revision:rev.n})
  if(estimate?.status==='approved') estimateBody+=form('estimate.markSent',`<p>${print} to share or print for the customer. This records the handoff, without sending an email.</p><label>Shared by<select name="channel"><option>printed</option><option>email</option><option>in person</option><option>phone</option></select></label>${field('Handoff note','note')}`,'Record estimate shared',{estimateId:estimate.id,version:estimate.version,revision:rev.n})
  if(estimate?.status==='sent') estimateBody+=form('estimate.authorise',`<p>Wait for a decision on this revision before submitting. Select exactly the lines the customer authorizes. Unselected lines are declined. Leave all boxes clear only for a full decline.</p><div class="checks">${lines.map((l:any)=>`<label class="check"><input type="checkbox" name="lineIds" value="${e(l.id)}"> ${e(l.description)} · ${money(l.unitCents-(l.unitDiscountCents??0))} × ${e(l.quantity)}</label>`).join('')}</div>${fleetFields}${field('Customer who authorized','customerName','text',asset?.customerName,'required')}<label>Authorization method<select name="method"><option>in person</option><option>phone</option><option>email reply</option><option>signed</option><option>other</option></select></label>${area('Authorization evidence / reference','evidence','','required')}`,'Record customer authorization',{estimateId:estimate.id,version:estimate.version,revision:rev.n})
  if(canPrice&&!estimate?.substituteFor&&!decided) {
   const linked=lines.some((l:EstimateLine)=>l.replaces)
   if(estimate){
    const values={estimateId:estimate.id,version:estimate.version,revision:rev.n}
    const revise=linked?reviseReplacement(view,rev,values):form('estimate.revise','<p>Enter every line to keep, including unchanged work. A new revision needs fresh approval and sharing.</p>'+estimateFields(state,job),'Prepare new revision',values)
    estimateBody+=`<details><summary>Prepare a revised estimate</summary>${revise}</details>`
   }
   if(!linked&&assetType(job.asset)==='vehicle')estimateBody+=tireQuoteForm(state,job,estimate,rev)
  }
 }
 if(estimate?.sent?.length)estimateBody+=`<h3>Recorded manual handoffs</h3><ul class="list">${estimate.sent.map((handoff:any)=>`<li class="plain"><p>Revision ${e(handoff.revision)} · ${e(handoff.method)} · ${e(handoff.recordedBy.name)} · ${when(handoff.at)}</p><p>${e(handoff.note)}</p><p>Manual handoff only; delivery is not confirmed.</p></li>`).join('')}</ul>`
 if(decided)estimateBody+=`<p>Customer decision: ${e(decided.customerName)} · ${when(decided.at)} · ${e(decided.method)}${decided.recordedBy?` · recorded by ${e(decided.recordedBy.name)}`:''}</p><p>${e(decided.evidence)}</p>${decided.fleet?`<p>Fleet PO ${e(decided.fleet.po)} · ${e(decided.fleet.authorizer.name)} · ${e(decided.fleet.label)}</p>`:''}`
 return box(estimate?.supplementOf?`Supplement ${estimate.sequence} · incremental scope`:'Estimate & customer authorization',`${estimate?.supplementOf?`<p>${e(estimate.reason)}</p><p>Separate customer decision. Earlier work keeps its recorded price.</p>`:''}${estimateBody}`,{id:estimate?`estimate-${estimate.id}`:'estimate',pill:superseded?badge('Superseded','amber'):estimate?status(estimate.status):''})
}
export function supplementForms(state:any,job:any,actor:Actor,view=repairLines(state,job)) {
 const root=view.quotes[0]
 if(!human(actor)||!root?.authorisation||!taxPolicy(state,job.asset?.assetType)||!openRepair(job))return ''
 const available=view.quotes.flatMap(q=>view.items(q)).filter(x=>x.replaceable>0)
 const choices=available.map(item=>{
  const {line,replaceable}=item
  return [replacementSource(item),
   `${lineLabel(item)} · ${line.description} · ${quantityText(line,replaceable)} unworked at ${unitPrice(line)}`] as [string,string]
 })
 return box('Additional scope on this repair',`<details><summary>Prepare an incremental supplement</summary>${form('estimate.prepare',`${area('Why this supplement is needed','reason','','required')}${estimateFields(state,job)}`,'Prepare supplement',{jobId:job.id,version:job.version,supplement:'yes'})}</details>${choices.length?`<details><summary>Change the price of unworked authorized scope</summary>${form('estimate.prepare',`${select('Authorized scope to reprice','replacementSource',choices)}${field('Unworked quantity to replace','replacementQuantity','number',Math.min(1,available[0].replaceable/1000),'required min="0.001" step="0.001"')}${field('New unit price (USD before tax)','replacementPrice','number','','required min="0" step="0.01"')}${area('Why this price change is needed','reason','','required')}<p>The earlier price remains authorized until the customer accepts this separate replacement. Completed quantities keep their recorded price and tax. The new quantity uses current shop tax settings.</p>`,'Prepare price-change supplement',{jobId:job.id,version:job.version,supplement:'yes'})}</details>`:''}`)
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
