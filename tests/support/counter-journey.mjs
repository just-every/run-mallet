import assert from 'node:assert/strict'
import {archive,installation,restore} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'

export async function counterFixture(h,unitCents=1250){
 await shopSetup(h)
 const item=await h.command('stock.item',{sku:'LAMP',barcode:'0987654321',name:'Safety light',unit:'each'})
 const bin=await h.command('stock.bin',{code:'Front shelf',barcode:'COUNTER-SHELF'})
 await h.command('stock.receive',{itemBarcode:item.barcode,binBarcode:bin.barcode,expectedQuantity:5,quantity:5,reference:'POS-fixture-stock',reason:'Counter stock received'})
 await h.command('counter.price',{barcode:item.barcode,version:item.version,unitCents})
 return {item,bin}
}

export async function counterCreditJourney(h){
 const {item,bin}=await counterFixture(h,333)
 const drawer=await h.command('drawer.open',{binId:bin.id,floatCents:1000})
 const drawerPath='/api/mallet/counter/drawers/'+drawer.id
 const cart=[{barcode:item.barcode,quantity:2}]
 const quotePath='/api/mallet/counter/quote?'
 const saleQuotePath=quotePath+new URLSearchParams({cart:JSON.stringify(cart)})
 const helper=await h.person('second-cashier@example.test','admin')
 const technician=await h.person('counter-technician@example.test')
 await h.api(drawerPath,undefined,{as:helper.cookie,status:403})
 assert.ok(!(await h.state({as:helper.cookie})).records.counterDrawer?.some(d=>d.id===drawer.id))
 await h.api(saleQuotePath,undefined,{as:technician.cookie,status:403})
 await h.api(saleQuotePath,undefined,{as:'',status:401})
 await h.stepUp(helper.cookie)
 await h.command('drawer.close',{drawerId:drawer.id,version:drawer.version,countedCashCents:1000},{as:helper.cookie,status:403})

 const contact=await h.command('contact.save',{name:'Cedar Counter',email:'cedar-counter@example.test',communication:'none'})
 const account=await h.command('customer.save',{name:'Cedar Counter',kind:'person',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'standard'})
 const deposit=await h.command('deposit.record',{accountId:account.id,amountCents:300,method:'cash',reference:'POS-fixture-credit',evidence:'Customer prepaid three dollars for a future purchase.'})
 const tender=await h.command('counter.tender',{name:'Warranty account',clearingAccount:'Warranty receivables',active:true})
 const quote=await h.api(saleQuotePath)
 const tenders=[{method:'customer-credit',sourceId:deposit.id,amountCents:300},{method:'other',tenderId:tender.id,amountCents:416}]
 const input={drawerId:quote.drawerId,cart,review:quote.review,reference:'POS-credit-sale',accountId:account.id,tenders,creditInstruction:'Use the three dollars prepaid on my account.'}
 const db=await h.mf.getD1Database('DB')
 await db.prepare("UPDATE mallet_session_proofs SET method='recovery'").run()
 assert.equal((await h.command('counter.sale',input,{status:403})).error,'step_up_required')
 await h.stepUp()
 await h.command('counter.sale',{...input,review:'older quote'},{status:409})
 await h.command('counter.sale',{...input,accountId:''},{status:409})
 await h.command('counter.sale',input,{as:technician.cookie,status:403})
 assert.equal((await h.state()).records.counterReceipt?.length??0,0)
 const sale=await h.command('counter.sale',input)
 assert.equal(sale.totals.totalCents,716)
 assert.deepEqual(await h.command('counter.sale',input),sale)
 await h.command('counter.sale',{...input,accountId:''},{status:409})
 let state=await h.state()
 assert.equal(state.records.deposit.find(d=>d.id===deposit.id).balance.unallocatedCents,0)
 assert.equal(state.records.counterReceipt.length,1)
 await h.command('deposit.refund',{depositId:deposit.id,version:deposit.version,amountCents:300,reference:'POS-block-double-refund',evidence:'Refund requested',confirm:'record-deposit-refund'},{status:409})

 const returnLines=[{lineId:sale.lines[0].id,quantity:1}],returnPath=quotePath+new URLSearchParams({saleId:sale.id,lines:JSON.stringify(returnLines)})
 const review=await h.api(returnPath)
 assert.deepEqual(review.tenders.map(t=>[t.method,t.amountCents]),[['customer-credit',300],['other',58]])
 const returnInput={drawerId:drawer.id,saleId:sale.id,lines:returnLines,review:review.review,reference:'POS-credit-return',reason:'Returned unopened',creditInstruction:'Restore the prepaid balance to my account.'}
 const refund=await h.command('counter.return',returnInput)
 assert.equal(refund.totals.salesTaxCents,25)
 state=await h.state()
 assert.equal(state.records.deposit.find(d=>d.id===deposit.id).balance.unallocatedCents,300)
 const ledger=(await h.api(drawerPath)).ledger
 assert.equal(ledger.expectedCashCents,1000)
 assert.deepEqual(ledger.tenders.find(t=>t.label==='Warranty account'),{label:'Warranty account',method:'other',receivedCount:1,receivedCents:416,refundedCount:1,refundedCents:58})
 const second=await h.api(returnPath)
 const last=await h.command('counter.return',{drawerId:drawer.id,saleId:sale.id,lines:returnLines,review:second.review,reference:'POS-credit-return-second',reason:'Second item returned'})
 assert.equal(refund.totals.salesTaxCents+last.totals.salesTaxCents,sale.totals.salesTaxCents)
 await h.api(returnPath,undefined,{status:409})
 const stocked=await h.api('/api/mallet/inventory')
 assert.equal(stocked.balances.find(b=>b.itemId===item.id&&b.binId===bin.id).onHandMilli,5000)

 const current=await h.api(drawerPath)
 const closed=await h.command('drawer.close',{drawerId:drawer.id,version:current.version,countedCashCents:1000})
 assert.equal(closed.close.deposit.totalCents,0)
 const fresh=await installation()
 try{
  const before=await h.state()
  await restore(fresh,await archive(h))
  const recovered=await fresh.api(drawerPath)
  assert.deepEqual(recovered.close,closed.close)
  await shopSetup(fresh)
  const after=await fresh.state()
  for(const kind of ['counterReceipt','counterDrawer','counterTender','drawerMovement','stockMovement']){
   assert.deepEqual(after.records[kind],before.records[kind],kind)
  }
  const receipt=await fresh.request('/app/counter/receipts/'+refund.id+'/print')
  assert.equal(receipt.status,200)
  assert.match(await receipt.text(),/Total refunded/)
 }finally{await fresh.close()}
}

export async function counterTrackedJourney(h){
 const {item,bin}=await counterFixture(h)
 const lot=await h.command('stock.lot',{itemBarcode:item.barcode,binBarcode:bin.barcode,quantity:1,serial:'LAMP-701',reference:'POS-serial-receipt',supplier:'Cedar',supplierLot:'L-101',unitCostCents:400,evidence:'Box label'})
 const drawer=await h.command('drawer.open',{binId:bin.id,floatCents:1000})
 const quoteCart=(cart,status=200)=>h.api('/api/mallet/counter/quote?'+new URLSearchParams({cart:JSON.stringify(cart)}),undefined,{status})
 const cart=[{barcode:item.barcode,quantity:1,lot:lot.serial}]
 await quoteCart([{...cart[0],quantity:0.5}],409)
 const quote=await quoteCart(cart)
 assert.equal(quote.lines[0].stock.serial,lot.serial)
 assert.equal(quote.cart[0].lot,lot.id)
 const sale=await h.command('counter.sale',{drawerId:drawer.id,cart:quote.cart,review:quote.review,reference:'POS-tracked-sale',tenders:[{method:'cash',amountCents:quote.totals.totalCents}]})
 const trace=()=>h.api('/api/mallet/trace?q=LAMP-701')
 assert.equal((await trace()).lots[0].remainingMilli,0)
 assert.equal((await trace()).counterReceipts[0].id,sale.id)
 await quoteCart(cart,409)
 const count=await h.command('stock.count',{itemBarcode:item.barcode,binBarcode:bin.barcode,mode:'blind',quantity:6,reason:'Attempt to count the sold serial again'})
 await h.command('stock.approveCount',{countId:count.id,version:count.version,lotId:lot.id,reason:'Sold serial cannot be counted'}, {status:409})
 const lines=[{lineId:sale.lines[0].id,quantity:1}]
 const getReturn=(lines,status=200)=>h.api('/api/mallet/counter/quote?'+new URLSearchParams({saleId:sale.id,lines:JSON.stringify(lines)}),undefined,{status})
 await getReturn([{...lines[0],quantity:0.5}],409)
 const review=await getReturn(lines)
 const returned=await h.command('counter.return',{saleId:sale.id,drawerId:drawer.id,lines,review:review.review,reference:'POS-tracked-return',reason:'Inspected original serial'})
 assert.deepEqual(returned.lines[0].stock,sale.lines[0].stock)
 assert.equal((await trace()).lots[0].remainingMilli,1000)
 const fresh=await installation()
 try{
  await restore(fresh,await archive(h))
  await shopSetup(fresh)
  await fresh.api('/api/mallet/counter/drawers/'+drawer.id,undefined,{status:403})
  const restored=await fresh.api('/api/mallet/trace?q=LAMP-701')
  assert.deepEqual(restored,await trace())
 }finally{await fresh.close()}
}

export async function delegatedCounterJourney(h){
 const {item,bin}=await counterFixture(h)
 const remote=await h.command('stock.bin',{code:'Other location',barcode:'POS-REMOTE-BIN'})
 await h.command('stock.location',{binId:remote.id,version:remote.version,location:'Other shop'})
 const cashier=await h.person('retail-cashier@example.test')
 const grantInput={operatorId:cashier.id,role:'cashier',location:'shop',version:0,refundCents:500,spendCents:50,reason:'Approved counter shift',confirm:'grant-staff'}
 const grant=await h.command('staff.grant',grantInput)
 const as=cashier.cookie
 const workspace=await h.request('/app/staff',{as})
 assert.match(await workspace.text(),/href="\/app\/counter"/)
 const counter=await h.request('/app/counter',{as})
 const screen=await counter.text()
 assert.equal(counter.status,200)
 assert.doesNotMatch(screen,/Other location|Set retail prices/)
 assert.equal((await h.command('drawer.open',{binId:remote.id,floatCents:500},{as,status:403})).error,'LOCATION_SCOPE')
 const drawer=await h.command('drawer.open',{binId:bin.id,floatCents:500},{as})
 const cart=[{barcode:item.barcode,quantity:1}]
 const quote=await h.api('/api/mallet/counter/quote?'+new URLSearchParams({cart:JSON.stringify(cart)}),undefined,{as})
 const sale=await h.command('counter.sale',{drawerId:drawer.id,cart,review:quote.review,reference:'POS-cashier-sale',tenders:[{method:'cash',amountCents:quote.totals.totalCents}]},{as})
 assert.equal(sale.cashier.id,cashier.id)
 assert.equal(sale.cashier.staffRole,'cashier')
 const lines=[{lineId:sale.lines[0].id,quantity:1}]
 const review=await h.api('/api/mallet/counter/quote?'+new URLSearchParams({saleId:sale.id,lines:JSON.stringify(lines)}),undefined,{as})
 const refund={saleId:sale.id,drawerId:drawer.id,lines,review:review.review,reference:'POS-cashier-refund',reason:'Customer returned the item'}
 assert.equal((await h.command('counter.return',refund,{as,status:403})).error,'REFUND_LIMIT')
 const drawerPath='/api/mallet/counter/drawers/'+drawer.id
 const current=await h.api(drawerPath,undefined,{as})
 assert.equal(current.ledger.cashSalesCents,quote.totals.totalCents)
 assert.equal(current.ledger.expectedCashCents,500+quote.totals.totalCents)
 assert.deepEqual(current.ledger.receipts.map(receipt=>receipt.id),[sale.id])
 assert.match(await (await h.request('/app/counter/drawers/'+drawer.id,{as})).text(),
  new RegExp(`Expected cash</dt><dd>\\$${((500+quote.totals.totalCents)/100).toFixed(2).replace('.', '\\.')}`))
 await h.api(drawerPath,undefined,{status:403})
 assert.equal((await h.command('drawer.move',{drawerId:drawer.id,version:current.version,direction:'out',amountCents:51,reason:'Till change'},{as,status:403})).error,'SPEND_LIMIT')
 const closed=await h.command('drawer.close',{drawerId:drawer.id,version:current.version,countedCashCents:500+quote.totals.totalCents},{as})
 assert.equal(closed.close.deposit.cashCents,quote.totals.totalCents)
 assert.equal((await h.state()).records.counterReceipt.length,1)
 await h.command('staff.revoke',{...grantInput,version:grant.version})
 assert.equal((await h.request('/app/counter',{as})).status,403)
 await h.command('drawer.open',{binId:bin.id,floatCents:500},{as,status:403})
}
