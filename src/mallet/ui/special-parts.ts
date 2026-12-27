// PART-006 uses the existing repair forms and advisor queue; these are internal notices, not customer messages.
import {e,field,area,form,box,money,when,rows,select} from './common'
import {human,type Actor} from '../auth'
import {activeAlternative,compareAlternatives,mustReceiveAlternative} from '../part-alternatives'
import {printPath} from './estimate-history'
import {estimateLabel,openRepair} from './repair-lines'
import {jobEstimates,authorizedCap,supersededSubstitute} from '../supplement-scope'
const etaFields=(part?:any)=>field('Supplier ETA (ISO with timezone)','eta','text',part?.revisions.at(-1).eta??'','required')+area('Supplier acknowledgment evidence','acknowledgment','','required maxlength="4000"')+area('Reason','reason','','required maxlength="2000"')

const usd=(label:string,name:string,value:unknown='0',required=true)=>field(label,name,'number',value,`${required?'required ':''}min="0" step="0.01"`)
function alternatives(state:any,job:any,part:any,refs:Record<string,unknown>){
 const data=compareAlternatives(state,job,part,new Date().toISOString()),active=activeAlternative(state,part)
 const current=rows(state,'purchaseOrder').find(po=>po.id===data.alternative?.purchaseId)
 const estimate=rows(state,'estimate').find(row=>row.id===data.alternative?.estimateId)
 const quote=data.quotes.find(q=>q.id===data.alternative?.quoteId)
 const status=estimate?.status==='authorised'?'Customer approval recorded':estimate?.status==='declined'?'Customer declined'
  :estimate&&supersededSubstitute(state,estimate)?'Superseded':!openRepair(job)?'Closed without a decision'
  :estimate?.status==='draft'?'Needs shop approval':estimate?.status==='approved'?'Ready to share':'Waiting for customer decision'
 const scope=estimate?`<a href="#estimate-${e(estimate.id)}">${e(estimateLabel(estimate,estimate.revisions.at(-1).n))}</a> · ${status}`
  :'Same customer price. The original charge stays in place with no additional estimate.'
 let body=current?`<p><a href="/app/purchasing#po-${e(current.id)}">Substitute PO ${e(current.reference)}</a> · ${e(current.status)} · ${money(current.totalCents)}
  ${quote?`<br>${e(quote.name)} · ${e(quote.sku)}`:''}<br>${scope}
  ${part.receipt?part.receipt.purchaseId===current.id?'<br>Substitute received.':'<br>Original part received. This draft did not supply the charge.':''}</p>`:''
 if(part.receipt||!['booked','working'].includes(job.status))return body
 if(current?.shortClose)body+=`<p>Short-closed · ${e(data.outstandingQuantity)} units still need physical receipt. Record a fresh quote for the outstanding quantity.</p>`
 body+=`<p>Current projected finish ${when(data.current.earliestFinishAt)}${data.current.pickupAt?' · promised pickup '+when(data.current.pickupAt):''}</p>`
 for(const quote of data.quotes){
  const pickup=quote.pickup
  body+=`<div class="plain"><h4>${e(quote.supplier)} · ${e(quote.sku)}</h4><p>${e(quote.reference)} · ${e(quote.availableMilli/1000)} ${e(quote.unit)} available · ${money(quote.totalCents)} landed including tax and freight<br>
   ETA ${when(quote.eta)} · order by ${when(quote.cutoffAt)} · customer price ${money(quote.customerUnitCents)} per unit<br>
   Projected finish ${when(pickup.earliestFinishAt)} · ${pickup.fitsBookedSlot?'Fits booked bay and technician slot':'Review bay and technician capacity'}${pickup.pickupAt?(pickup.status==='on-plan'?' · Within pickup projection':' · Pickup needs review'):''}</p>
   <p>${e(quote.evidence)} · ${e(quote.by.name)}</p>`
  if(quote.issues.length)body+=`<p><strong>Unavailable for this draft.</strong> ${e(quote.issues.join(' · '))}</p>`
  for(const po of quote.openPurchases)body+=`<p><a href="/app/purchasing#po-${e(po.id)}">Open PO ${e(po.reference)}</a> · ${e(po.status)} · expected ${when(po.expectedAt)}</p>`
  if(!active&&!quote.issues.length&&(!current||current.shortClose||data.alternative?.quoteId!==quote.id))body+=`<details><summary>Prepare substitute draft</summary>${form('specialPart.prepareAlternative',field('PO reference','reference','text','','required')+area('Ship-to address','shipTo','','required'),'Prepare drafts',{...refs,quoteId:quote.id})}</details>`
  body+='</div>'
 }
 const items:[string,string][]=rows(state,'stockItem').map(item=>[item.id,item.sku+' · '+item.name])
 if(!active)body+=items.length?`<details><summary>Record supplier quote</summary>${form('specialPart.quote',
  select('Quoted part','itemId',items)+field('Supplier','supplier','text','','required')+field('Supplier quote reference','reference','text','','required')
  +select('Fitment for this repair','fitment',[['unverified','Unverified'],['fits','Fits this repair'],['incompatible','Incompatible']])
  +select('Quality and warranty','quality',[['unverified','Unverified'],['meets','Meets requirements'],['fails','Does not meet requirements']])
  +area('Quote, fitment and warranty evidence','evidence','','required maxlength="2000"')
  +field('Available quantity','availableQuantity','number','','required min="0" step="0.001"')
  +usd('Supplier unit cost (USD)','unitUsd','')+usd('Supplier tax (USD)','taxUsd')+usd('Freight (USD)','freightUsd')
  +usd('Customer unit price (USD, optional)','customerUnitUsd','',false)
  +field('Quoted arrival (ISO with timezone)','eta','text','','required')+field('Order cutoff (ISO with timezone)','cutoffAt','text','','required'),
  'Save staff-recorded quote',refs)}</details>`:'<p><a href="/app/inventory">Register the quoted parts in inventory</a> to compare substitutes.</p>'
 return box('Backorder alternatives',body)
}

export function specialPartsPanel(state:any,job:any,actor:Actor){
 if(!human(actor))return ''
 const parts=rows(state,'specialPart').filter(p=>p.jobId===job.id),open=['booked','working'].includes(job.status)
 const choices=jobEstimates(state,job).filter(q=>!q.substituteFor&&q.revisions.at(-1).approval&&q.authorisation?.revision===q.revisions.at(-1).n).flatMap(q=>q.revisions.at(-1).lines.filter((l:any)=>l.kind==='part'&&q.authorisation.lineIds.includes(l.id)&&authorizedCap(state,q,l)>job.actuals.filter((a:any)=>a.estimateId===q.id&&a.revision===q.revisions.at(-1).n&&a.lineId===l.id).reduce((n:number,a:any)=>n+a.quantityMilli,0)&&!parts.some(p=>p.estimateId===q.id&&p.revision===q.revisions.at(-1).n&&p.lineId===l.id)).map((l:any)=>[JSON.stringify({estimateId:q.id,revision:q.revisions.at(-1).n,lineId:l.id}),`${l.description} · ${money(l.unitCents-(l.unitDiscountCents??0))} per unit · revision ${q.revisions.at(-1).n}`] as [string,string]))
 if(!parts.length&&(!open||!choices.length))return ''
 let content='<p>Staff-recorded supplier acknowledgments retain the evidence below; Mallet has not verified the supplier or placed an order. A passed ETA never means a part has arrived. These records link existing approved charges and add no invoice charge.</p>'
 for(const part of parts){
  const revision=part.revisions.at(-1),refs={jobId:job.id,version:job.version,specialPartId:part.id,partVersion:part.version}
  const active=activeAlternative(state,part),substituteRequired=mustReceiveAlternative(state,part)
  const source=rows(state,'estimate').find(q=>q.jobId===job.id&&q.id===part.estimateId)
  const charge=source?`<a href="${e(printPath(source,part.revision))}">${e(estimateLabel(source,part.revision))}</a>`:'Original source unavailable'
  content+=`<article><h3>${e(part.charge.description)}</h3><p>${e(revision.supplier??part.supplier)} · order ${e(revision.orderReference??part.orderReference)}<br>Originally approved quantity ${e(part.charge.quantity)} × ${money(part.charge.unitCents)} · ${money(part.charge.totalCents)} including frozen tax<br>${charge}</p><p>Supplier ETA ${when(revision.eta)} · ${part.receipt?'Physical receipt confirmed':'Waiting for actual arrival'}</p>`
  content+=`<details><summary>Supplier acknowledgment history</summary><ol>${part.revisions.map((r:any)=>`<li>Revision ${e(r.n)} · ETA ${when(r.eta)} · ${e(r.reason)}<br>${r.supplier?e(r.supplier)+' · order '+e(r.orderReference)+'<br>':''}${e(r.acknowledgment)}<br>Recorded by ${e(r.by.name)} · ${when(r.at)}</li>`).join('')}</ol></details>`
  if(part.receipt)content+=`<p>Received ${e(part.receipt.quantityMilli/1000)} · ${when(part.receipt.receivedAt)} · ${e(part.receipt.reference)}<br>Recorded by ${e(part.receipt.by.name)} · ${when(part.receipt.at)}</p>`
  else if(open){
   const supplierRef=active?field('Substitute supplier order reference','orderReference','text',revision.orderReference??'','required'):''
   if(active||!substituteRequired)content+=`<details><summary>${active?'Record substitute acknowledgment or delay':'Update supplier ETA'}</summary>${form('specialPart.delay',supplierRef+etaFields(part),active?'Save supplier update':'Record supplier delay',refs)}</details>`
   if(!substituteRequired)content+=`<details><summary>Record physical receipt</summary>${form('specialPart.receive',field('Physical receipt (ISO with timezone)','receivedAt','text','','required')+area('Receiving reference','receiptReference','','required maxlength="2000"')+'<p>Confirm the full linked quantity was physically received. ETA or acknowledgment alone is not receipt.</p>','Confirm physical receipt',refs)}</details>`
  }
  if(open||part.alternative)content+=alternatives(state,job,part,refs)
  content+='</article>'
 }
 if(open&&choices.length)content+=`<details><summary>Link a special-order part</summary>${form('specialPart.record',select('Approved part','source',choices)+field('Supplier','supplier','text','','required maxlength="200"')+field('Supplier order reference','orderReference','text','','required maxlength="200"')+etaFields(),'Record special part',{jobId:job.id,version:job.version})}</details>`
 return box('Special-order parts',content,{id:'special-parts'})
}
export function specialPartNotices(state:any,actor:Actor){
 if(!human(actor))return ''
 const notices=rows(state,'specialPartNotice'),parts=rows(state,'specialPart')
 if(!notices.length)return ''
 return box('Special-part notices',`<p>Internal notices for the owner and service advisors. No email or SMS was sent. Review a delay before deciding whether to revise the customer pickup promise.</p>`+notices.map(n=>{const part=parts.find(p=>p.id===n.specialPartId),job=rows(state,'job').find(j=>j.id===n.jobId),r=part?.revisions.find((r:any)=>r.n===n.revision),po=rows(state,'purchaseOrder').find(po=>po.id===n.purchaseId);return `<article><h3><a href="/app/jobs/${e(n.jobId)}#special-parts">${e(job?.title)} · ${e(part?.charge.description)}</a></h3><p>${e(po?.supplier??r?.supplier??part?.supplier)} · order ${e(po?.reference??r?.orderReference??part?.orderReference)}<br>${e(n.kind==='backorder'?'Backorder recorded':n.kind==='delay'?'Supplier ETA changed':'Physical receipt recorded')} · ${when(n.at)}<br>${po?'Goods receipt '+e(part?.receipt?.reference):'Supplier ETA '+when(r?.eta)+' · '+e(r?.acknowledgment)}</p>${n.review?`<p>Reviewed by ${e(n.review.by.name)} · ${when(n.review.at)} · ${e(n.review.reason)}</p>`:form('specialPart.review',area('Review note','reason','','required maxlength="2000"'),'Mark reviewed',{noticeId:n.id,version:n.version})}</article>`}).join(''),{id:'special-part-notices'})
}
