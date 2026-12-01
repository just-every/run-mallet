import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {heldPolicy} from '../../src/modules/agent-door/conformance/crypto.mjs'
import {authorise} from '../harness.mjs'

export async function seedBackorder(h,offset=0) {
 const at=hours=>new Date(Date.now()+(offset+hours)*3_600_000).toISOString()
 const suffix=randomUUID().slice(0,8)
 const asset=await h.command('asset.create',{customerName:'Cedar Workshop',customerEmail:'cedar@example.test',label:'Cedar delivery van',identifier:'VAN-'+suffix})
 let job=await h.command('job.book',{assetId:asset.id,version:asset.version,technicianId:(await h.state()).actor.id,
  title:'Replace front pads',bayId:'Parts Bay '+suffix,startAt:at(4),endAt:at(7)})
 const current=async()=> (await h.state()).records.job.find(row=>row.id===job.id)
 const root=await authorise(h,await h.command('estimate.prepare',{jobId:job.id,version:job.version,lines:[
  {kind:'part',description:'Front pads',quantity:2,unitCents:2500},{kind:'labor',description:'Install and test',quantity:1.5,unitCents:8000},
 ]}))
 job=await current()
 const promise=await h.command('promise.set',{jobId:job.id,version:job.version,pickupAt:at(8),reason:'Pickup agreed at intake'})
 let part=await h.command('specialPart.record',{jobId:job.id,version:job.version,estimateId:root.id,revision:1,lineId:root.revisions[0].lines[0].id,
  supplier:'Original supplier',orderReference:'ORIGINAL-'+suffix,acknowledgment:'Supplier confirmed the remaining sets are delayed.',eta:at(30),reason:'Original part backordered'})
 const item=await h.command('stock.item',{sku:'FIT-'+suffix,name:'Ceramic front pads',barcode:'FIT-'+suffix,unit:'set'})
 const wrong=await h.command('stock.item',{sku:'WRONG-'+suffix,name:'Rear pads',barcode:'WRONG-'+suffix,unit:'set'})
 const refs=()=>({jobId:job.id,version:job.version,specialPartId:part.id,partVersion:part.version})
 const quote={itemId:item.id,supplier:'Local counter',reference:'QUOTE-'+suffix,fitment:'fits',quality:'meets',
  evidence:'Cross-referenced the vehicle and front axle to the supplier catalog. Ceramic grade and matching warranty.',availableQuantity:2,
  unitCents:1950,taxCents:200,freightCents:100,customerUnitCents:2920,eta:at(3),cutoffAt:at(2)}
 part=await h.command('specialPart.quote',{...refs(),...quote,itemId:wrong.id,supplier:'Bargain counter',fitment:'incompatible',
  evidence:'Catalog lists these pads for the rear axle.',unitCents:900})
 part=await h.command('specialPart.quote',{...refs(),...quote})
 return {at,item,wrong,job,root,promise,part,current,quote,refs:refs(),reference:'SUB-'+suffix,shipTo:'18 Morse Road'}
}

async function mcp(h,key,name,args) {
 const response=await h.request('/mcp',{method:'POST',as:'',headers:{authorization:'Bearer '+key.token,
  'MCP-Protocol-Version':'2026-07-28','Mcp-Method':'tools/call','Mcp-Name':name},
  body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}}})
 assert.equal(response.status,200)
 const {result}=await response.json()
 return {value:result.structuredContent,decision:result._meta?.['com.runeditrun/decision'],error:result._meta?.['com.runeditrun/error']}
}

export async function partAlternativesJourney(h) {
 await h.command('tax.configure',{ratePercent:10,partsTaxable:true,laborTaxable:true})
 const fixture=await seedBackorder(h),{at,item,wrong,job,root,promise,part,current,refs,reference,shipTo}=fixture
 const good=part.quotes.find(q=>q.itemId===item.id),bad=part.quotes.find(q=>q.itemId===wrong.id),key=await h.command('agent.create',{label:'Backorder advisor'})
 await h.api('/agents/api/policy',{document:heldPolicy()},{method:'PUT'})
 const compare='mallet.advisor.compareParts',source='mallet.advisor.source',call=(name,args)=>mcp(h,key,name,args)
 const discovery=await call(compare,{jobId:job.id})
 assert.deepEqual(discovery.value.backorders,[{id:part.id,description:'Front pads',quoteCount:2}])
 const compared=await call(compare,{jobId:job.id,specialPartId:part.id})
 assert.equal(compared.value.current.status,'at-risk')
 assert.deepEqual(compared.value.quotes.map(q=>[q.id,q.totalCents,q.issues]),[[good.id,4200,[]],[bad.id,2100,['Incompatible fitment']]])
 assert.equal(compared.value.quotes[0].pickup.status,'on-plan')
 assert.equal(compared.value.quotes[0].pickup.fitsBookedSlot,true)
 const before=await h.state(),mailCount=h.messages.length
 const input={...refs,reference,shipTo,expected_revision:part.version}
 const rejected=await call(source,{...input,quoteId:bad.id,idempotency_key:randomUUID()})
 assert.equal(rejected.error?.code,'alternative_quote')
 assert.deepEqual((await h.state()).records,before.records,'Refusal preserves business state')
 const draft=await call(source,{...input,quoteId:good.id,idempotency_key:randomUUID()})
 assert.equal(draft.decision.disposition,'review')
 const {purchase,supplement}=draft.value
 assert.equal(purchase.status,'draft');assert.equal(purchase.approval,null);assert.equal(purchase.totalCents,4200)
 assert.equal(purchase.lines[0].itemId,item.id);assert.equal(purchase.lines[0].jobId,job.id)
 assert.equal(purchase.by.attribution.agent.name,key.label)
 assert.equal(supplement.status,'draft');assert.equal(supplement.authorisation,null)
 const replacement=supplement.revisions[0].lines[0]
 assert.deepEqual(replacement.replaces,{estimateId:root.id,revision:1,lineId:root.revisions[0].lines[0].id,quantityMilli:2000})
 assert.equal(replacement.unitCents,2920)
 const saved=await h.state()
 assert.deepEqual(saved.records.promisePlan,before.records.promisePlan)
 assert.deepEqual(saved.records.promise,before.records.promise)
 assert.equal(h.messages.length,mailCount)
 assert.equal(saved.records.purchaseSubmission,undefined)
 const repairPage=await h.request('/app/jobs/'+job.id)
 assert.equal(repairPage.status,200)
 assert.match(await repairPage.text(),/Backorder alternatives[\s\S]*Incompatible fitment[\s\S]*Record supplier quote/)
 const purchasingPage=await h.request('/app/purchasing')
 assert.equal(purchasingPage.status,200)
 assert.match(await purchasingPage.text(),/Backorder alternatives and customer approval/)
 const approve={purchaseId:purchase.id,version:purchase.version,reason:'Reviewed the exact substitute supplier terms'}
 assert.equal((await h.command('purchase.approve',approve,{status:409})).error,'ALTERNATIVE_CONSENT')
 const work=async()=>({jobId:job.id,version:(await current()).version,estimateId:supplement.id,revision:1,lineId:replacement.id,quantity:2})
 assert.equal((await h.command('work.record',await work(),{status:409})).error,'NOT_AUTHORISED')
 await authorise(h,supplement)
 let po=await h.command('purchase.approve',approve)
 assert.equal(po.approval.totalCents,4200)
 const partRefs=()=>({jobId:job.id,version:saved.records.job.find(row=>row.id===job.id).version,specialPartId:part.id,partVersion:draft.value.version})
 const acknowledged=await h.command('specialPart.delay',{...partRefs(),orderReference:'LOCAL-ACK',eta:at(10),
  acknowledgment:'Counter confirmed the exact substitute and later delivery.',reason:'Supplier acknowledgment updated the pickup projection'})
 assert.equal(acknowledged.receipt,null)
 const plan=async()=> (await h.state()).records.promisePlan.find(row=>row.jobId===job.id)
 const planPart=async()=> (await plan()).revisions.at(-1).parts.find(row=>row.specialPartId===part.id)
 assert.equal((await planPart()).receivedAt,null)
 const proposal=await h.command('promise.propose',{jobId:job.id,version:(await current()).version,promiseVersion:promise.version,planVersion:(await plan()).version,
  pickupAt:at(13),reason:'Customer pickup reviewed against the acknowledged supplier delay and remaining labor'})
 const notice=await h.command('promise.approveAndNotify',{proposalId:proposal.id,proposalVersion:proposal.version})
 assert.equal(notice.newPickupAt,proposal.pickupAt)
 assert.equal((await planPart()).receivedAt,null)
 const blocked=async()=> (await h.api('/api/mallet/board')).stages.flatMap(s=>s.cards).find(c=>c.jobId===job.id)
 assert.equal((await blocked()).stage,'parts')
 assert.equal((await h.command('work.record',await work(),{status:409})).error,'PART_NOT_RECEIVED')
 assert.equal((await h.command('specialPart.receive',{...partRefs(),partVersion:acknowledged.version,receivedAt:new Date().toISOString(),receiptReference:'Wrong receiving door'},{status:409})).error,'ALTERNATIVE_RECEIVING')
 const bin=await h.command('stock.bin',{code:'RECEIVING',barcode:'RECEIVING'})
 const receiving={purchaseId:po.id,version:po.version,lineId:po.lines[0].id,itemBarcode:item.barcode,binBarcode:bin.barcode,quantity:1,reference:'RECEIPT-1'}
 assert.equal((await h.command('purchase.receive',{...receiving,itemBarcode:wrong.barcode},{status:409})).error,'WRONG_PART')
 const first=await h.command('purchase.receive',receiving)
 assert.equal((await planPart()).receivedAt,null)
 assert.equal((await blocked()).stage,'parts')
 po=(await h.state()).records.purchaseOrder.find(row=>row.id===po.id)
 const last=await h.command('purchase.receive',{...receiving,version:po.version,reference:'RECEIPT-2'})
 assert.equal((await planPart()).receivedAt,last.at)
 assert.equal((await blocked()).stage,'work')
 const delivered=(await h.state()).records.specialPart.find(row=>row.id===part.id)
 assert.deepEqual(new Set(delivered.receipt.purchaseReceiptIds),new Set([first.id,last.id]))
 assert.equal(delivered.receipt.quantityMilli,2000)
 const worked=await h.command('work.record',await work())
 assert.equal(worked.actuals.length,1);assert.equal(worked.actuals[0].estimateId,supplement.id)
 assert.equal((await h.command('work.record',{jobId:job.id,version:worked.version,estimateId:root.id,revision:1,lineId:replacement.replaces.lineId,quantity:1},{status:409})).error,'QUANTITY_EXCEEDED')
}
