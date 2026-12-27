import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {heldPolicy} from '../../src/modules/agent-door/conformance/crypto.mjs'
import {archive,authorise,restore,run} from '../harness.mjs'
import {portalSignIn} from './portal-journey.mjs'

export async function seedBackorder(h,offset=0,customer) {
 const at=hours=>new Date(Date.now()+(offset+hours)*3_600_000).toISOString()
 const suffix=randomUUID().slice(0,8)
 let asset=await h.command('asset.create',{customerName:'Cedar Workshop',customerEmail:'cedar@example.test',label:'Cedar delivery van',identifier:'VAN-'+suffix})
 if(customer)asset=await h.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:customer.id,customerVersion:customer.version,reason:'Reviewed fleet vehicle ownership'})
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

async function mcp(h,key,name,args,status=200) {
 const response=await h.request('/mcp',{method:'POST',as:'',headers:{authorization:'Bearer '+key.token,
  'MCP-Protocol-Version':'2026-07-28','Mcp-Method':'tools/call','Mcp-Name':name},
  body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}}})
 assert.equal(response.status,status)
 const raw=await response.text()
 assert.match(raw,/^\s*\{/,name+' returned '+raw.slice(0,500))
 const {result,error}=JSON.parse(raw)
 return {value:result?.structuredContent,decision:result?._meta?.['com.runeditrun/decision'],error:result?._meta?.['com.runeditrun/error']??error?.data}
}

export async function partAlternativesJourney(h) {
 const setup=await h.mf.dispatchFetch(h.origin+'/setup',{method:'POST',redirect:'manual',
  headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},
  body:'confirm=yes&ratePercent=10&partsTaxable=yes&laborTaxable=yes'})
 assert.equal(setup.status,303)
 const contact=await h.command('contact.save',{name:'Cedar payer',email:'cedar@example.test',communication:'none'})
 const customer=await h.command('customer.save',{name:'Cedar Workshop',kind:'business',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'unknown'})
 const fixture=await seedBackorder(h,0,customer),{at,item,wrong,job,root,promise,part,current,refs,reference,shipTo}=fixture
 const portal=await portalSignIn(h,contact.email,customer.name)
 const portalVisit=async()=>{
  const view=await h.api('/api/mallet/portal/repairs',undefined,{as:portal.cookie})
  return view.vehicles.flatMap(vehicle=>vehicle.currentRepairs).find(visit=>visit.id===job.id)
 }
 const good=part.quotes.find(q=>q.itemId===item.id),bad=part.quotes.find(q=>q.itemId===wrong.id),key=await h.command('agent.create',{label:'Backorder advisor',partsSourcing:true})
 const policy=await h.request('/agents/api/policy',{method:'PUT',body:{document:heldPolicy()}})
 assert.equal(policy.status,200,await policy.text())
 const compare='mallet.advisor.compare_parts',source='mallet.advisor.source',call=(name,args)=>mcp(h,key,name,args)
 const originalKey=await h.command('agent.create',{label:'Original preparation scope'})
 const refusal=await mcp(h,originalKey,compare,{jobId:job.id},403)
 assert.equal(refusal.error?.code,'insufficient_scope');assert.equal(refusal.value,undefined)
 const rotated=await h.command('agent.rotate',{id:originalKey.id,partsSourcing:true})
 assert.equal((await mcp(h,rotated,compare,{jobId:job.id},403)).error?.code,'insufficient_scope')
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
 assert.equal((await portalVisit()).stage,'approval','The portal reflects the active replacement estimate awaiting approval')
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
 assert.equal((await h.command('specialPart.record',{jobId:job.id,version:(await current()).version,estimateId:supplement.id,
  revision:1,lineId:replacement.id},{status:409})).error,'ALTERNATIVE_ORDERED')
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
 assert.equal((await portalVisit()).stage,'parts')
 assert.equal((await h.command('work.record',await work(),{status:409})).error,'PART_NOT_RECEIVED')
 assert.equal((await h.command('specialPart.receive',{...partRefs(),partVersion:acknowledged.version,receivedAt:new Date().toISOString(),receiptReference:'Wrong receiving door'},{status:409})).error,'ALTERNATIVE_RECEIVING')
 const bin=await h.command('stock.bin',{code:'RECEIVING',barcode:'RECEIVING'})
 const receiving={purchaseId:po.id,version:po.version,lineId:po.lines[0].id,itemBarcode:item.barcode,binBarcode:bin.barcode,quantity:1,reference:'RECEIPT-1'}
 assert.equal((await h.command('purchase.receive',{...receiving,itemBarcode:wrong.barcode},{status:409})).error,'WRONG_PART')
 const first=await h.command('purchase.receive',receiving)
 assert.equal((await planPart()).receivedAt,null)
 const workPanel=async()=>{
  const page=await h.request('/app/jobs/'+job.id)
  assert.equal(page.status,200)
  return (await page.text()).split('id="work"')[1].split('</section>')[0]
 }
 const held=await workPanel()
 assert.match(held,/held until physical receipt/)
 assert.ok(!held.includes(`<option value="${replacement.id}"`),'A partial receipt cannot unlock the substitute')
 assert.equal((await blocked()).stage,'parts')
 po=(await h.state()).records.purchaseOrder.find(row=>row.id===po.id)
 const blockerView=async()=> (await h.api('/api/mallet/repairs/'+job.id+'/blockers')).current
 let blockers=await blockerView()
 assert.equal(blockers.nextAction.command,'purchase.receive')
 assert.equal(blockers.nextAction.input.purchaseId,po.id)
 const labor=root.revisions[0].lines[1]
 await h.command('work.record',{jobId:job.id,version:(await current()).version,estimateId:root.id,revision:1,lineId:labor.id,quantity:1.5})
 assert.equal((await h.command('job.complete',{jobId:job.id,version:(await current()).version},{status:409})).error,'PART_NOT_RECEIVED')
 await h.command('purchase.shortClose',{purchaseId:po.id,version:po.version,reason:'Supplier cannot fill the last set'})
 assert.equal((await planPart()).receivedAt,null)
 assert.equal((await blockerView()).nextAction.command,null)
 const recoveryRefs={...partRefs(),version:(await current()).version,partVersion:acknowledged.version}
 assert.equal((await h.command('specialPart.receive',{...recoveryRefs,receivedAt:new Date().toISOString(),receiptReference:'Original order'},{status:409})).error,'ALTERNATIVE_RECEIVING')
 const stale=await call(compare,{jobId:job.id,specialPartId:part.id})
 assert.equal(stale.value.outstandingQuantity,1)
 assert.match(stale.value.quotes.find(q=>q.id===good.id).issues.join(' '),/outstanding quantity/)
 const refreshed=await h.command('specialPart.quote',{...recoveryRefs,...fixture.quote,supplier:'Second counter',
  reference:'REMAINING-QUOTE',availableQuantity:1,unitCents:2100,customerUnitCents:null})
 assert.equal(refreshed.quotes.at(-1).customerUnitCents,2920)
 const recovery=await call(source,{...recoveryRefs,partVersion:refreshed.version,expected_revision:refreshed.version,
  quoteId:refreshed.quotes.at(-1).id,reference:reference+'-BALANCE',shipTo,idempotency_key:randomUUID()})
 assert.equal(recovery.value.purchase.lines[0].quantityMilli,1000)
 assert.equal(recovery.value.purchase.totalCents,2400)
 assert.equal(recovery.value.supplement.id,supplement.id)
 assert.equal(recovery.value.supplement.reused,true)
 po=await h.command('purchase.approve',{...approve,purchaseId:recovery.value.purchase.id,version:recovery.value.purchase.version})
 const last=await h.command('purchase.receive',{...receiving,purchaseId:po.id,lineId:po.lines[0].id,version:po.version,reference:'RECEIPT-2'})
 assert.equal((await planPart()).receivedAt,last.at)
 assert.equal((await planPart()).source,'physical purchase receipts')
 assert.match((await planPart()).sourceNote,/Second counter.*RECEIPT-2/)
 assert.equal((await blocked()).stage,'work')
 assert.equal((await blockerView()).blockers.some(blocker=>blocker.kind==='backorder'),false)
 const delivered=(await h.state()).records.specialPart.find(row=>row.id===part.id)
 assert.deepEqual(new Set(delivered.receipt.purchaseReceiptIds),new Set([first.id,last.id]))
 assert.equal(delivered.receipt.quantityMilli,2000)
 const available=await workPanel()
 assert.ok(available.includes(`<option value="${replacement.id}"`),'Full receipt unlocks the accepted substitute')
 assert.ok(!available.includes(`<option value="${replacement.replaces.lineId}"`),'Transferred units cannot also be recorded at the original price')
 const worked=await h.command('work.record',await work())
 assert.equal(worked.actuals.length,2);assert.equal(worked.actuals.at(-1).estimateId,supplement.id)
 assert.equal((await h.command('work.record',{jobId:job.id,version:worked.version,estimateId:root.id,revision:1,lineId:replacement.replaces.lineId,quantity:1},{status:409})).error,'QUANTITY_EXCEEDED')

 // The signed-in repair form can replace an undecided draft with a quote at the existing price.
 const fallback=await seedBackorder(h,48)
 const crossRepair=await call(compare,{jobId:fallback.job.id,specialPartId:part.id})
 assert.equal(crossRepair.error?.code,'not_found');assert.equal(crossRepair.value,undefined)
 const firstDraft=await h.command('specialPart.prepareAlternative',{...fallback.refs,quoteId:fallback.part.quotes[1].id,
  reference:fallback.reference,shipTo:fallback.shipTo})
 const nativeForm=async(command,input)=>{
  const response=await h.mf.dispatchFetch(h.origin+'/app/actions',{method:'POST',redirect:'manual',
   headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({command,...input})})
  assert.equal(response.status,303)
  assert.equal(response.headers.get('location'),'/app/jobs/'+fallback.job.id+'#special-parts')
 }
 const {quote}=fallback,updatedRefs={...fallback.refs,version:(await fallback.current()).version,partVersion:firstDraft.version}
 await nativeForm('specialPart.quote',{...updatedRefs,...quote,reference:'Revised staff quote',unitUsd:'20',taxUsd:'2',freightUsd:'1',customerUnitUsd:''})
 const updated=(await h.state()).records.specialPart.find(row=>row.id===fallback.part.id)
 await nativeForm('specialPart.prepareAlternative',{...updatedRefs,partVersion:updated.version,quoteId:updated.quotes.at(-1).id,
  reference:fallback.reference+'-UNCHANGED',shipTo:fallback.shipTo})
 const state=await h.state(),selected=state.records.specialPart.find(row=>row.id===fallback.part.id).alternative
 assert.equal(selected.estimateId,null)
 const fallbackHtml=await (await h.request('/app/jobs/'+fallback.job.id)).text()
 const obsolete=fallbackHtml.split(`id="estimate-${firstDraft.supplement.id}"`)[1].split('</section>')[0]
 assert.match(obsolete,/Superseded substitute/);assert.doesNotMatch(obsolete,/Approve estimate/)
 assert.match(fallbackHtml,/Same customer price\. The original charge stays in place/)
 assert.equal(state.records.estimate.filter(row=>row.jobId===fallback.job.id).length,2,'Same price creates no additional supplement')
 assert.equal((await h.command('purchase.approve',{purchaseId:firstDraft.purchase.id,version:1,reason:'Old draft'},{status:409})).error,'ALTERNATIVE_SUPERSEDED')
 assert.equal((await h.command('estimate.approve',{estimateId:firstDraft.supplement.id,version:1,revision:1},{status:409})).error,'ALTERNATIVE_SUPERSEDED')
 let samePricePo=await h.command('purchase.approve',{purchaseId:selected.purchaseId,version:1,reason:'Existing authorized customer price'})
 const fallbackCard=(await h.api('/api/mallet/board')).stages.flatMap(s=>s.cards).find(card=>card.jobId===fallback.job.id)
 assert.equal(fallbackCard.stage,'parts')
 await h.command('purchase.receive',{...receiving,purchaseId:samePricePo.id,lineId:samePricePo.lines[0].id,
  version:samePricePo.version,itemBarcode:fallback.item.barcode,reference:'UNCHANGED-PARTIAL'})
 samePricePo=(await h.state()).records.purchaseOrder.find(row=>row.id===samePricePo.id)
 await h.command('purchase.shortClose',{purchaseId:samePricePo.id,version:samePricePo.version,reason:'Supplier cancelled the balance'})
 const sourceLine=fallback.root.revisions[0].lines[0]
 assert.equal((await h.command('estimate.prepare',{jobId:fallback.job.id,version:(await fallback.current()).version,
  supplement:true,reason:'Attempted generic replacement',lines:[{kind:'part',description:'Another set',quantity:2,unitCents:2800,
   replaces:{estimateId:fallback.root.id,revision:1,lineId:sourceLine.id}}]},{status:409})).error,'ALTERNATIVE_ORDERED')
 assert.equal((await h.command('specialPart.receive',{...updatedRefs,partVersion:state.records.specialPart.find(row=>row.id===fallback.part.id).version,
  receivedAt:new Date().toISOString(),receiptReference:'UNRELATED-ORIGINAL'},{status:409})).error,'ALTERNATIVE_RECEIVING')

 const exported=(await h.state()).records,backup=await archive(h)
 await run(async other=>{
  const otherKey=await other.command('agent.create',{label:'Separate company advisor',partsSourcing:true})
  const otherPolicy=await other.request('/agents/api/policy',{method:'PUT',body:{document:heldPolicy()}})
  assert.equal(otherPolicy.status,200)
  const foreign=await mcp(other,otherKey,compare,{jobId:job.id,specialPartId:part.id})
  assert.equal(foreign.error?.code,'not_found')
  assert.equal(foreign.value,undefined)
 },{bindings:{OWNER_EMAIL:'other-backorders@example.test'}})
 await run(async fresh=>{
  await restore(fresh,backup)
  assert.deepEqual((await fresh.state()).records,exported,'Native restore preserves each sourcing and receiving field')
  const graph=await fresh.api('/api/mallet/repairs/'+job.id)
  assert.deepEqual(new Set(graph.records.purchaseReceipt.map(row=>row.id)),new Set([first.id,last.id]))
  assert.equal(graph.records.purchaseOrder.find(row=>row.id===po.id).staffQuoteId,refreshed.quotes.at(-1).id)
 },{bindings:{OWNER_EMAIL:'restored-backorders@example.test'}})
}
