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
 const quote=await h.api(saleQuotePath)
 const helper=await h.person('second-cashier@example.test','admin')
 const technician=await h.person('counter-technician@example.test')
 await h.api(drawerPath,undefined,{as:helper.cookie,status:403})
 await h.api(saleQuotePath,undefined,{as:technician.cookie,status:403})
 await h.api(saleQuotePath,undefined,{as:'',status:401})
 await h.stepUp(helper.cookie)
 await h.command('drawer.close',{drawerId:drawer.id,version:drawer.version,countedCashCents:1000},{as:helper.cookie,status:403})

 const contact=await h.command('contact.save',{name:'Cedar Counter',email:'cedar-counter@example.test',communication:'none'})
 const account=await h.command('customer.save',{name:'Cedar Counter',kind:'person',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'standard'})
 const deposit=await h.command('deposit.record',{accountId:account.id,amountCents:300,method:'cash',reference:'POS-fixture-credit',evidence:'Customer prepaid three dollars for a future purchase.'})
 const tender=await h.command('counter.tender',{name:'Warranty account',clearingAccount:'Warranty receivables',active:true})
 const tenders=[{method:'customer-credit',sourceId:deposit.id,amountCents:300},{method:'other',tenderId:tender.id,amountCents:416}]
 const input={drawerId:quote.drawerId,cart,review:quote.review,reference:'POS-credit-sale',accountId:account.id,tenders}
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
 const refund=await h.command('counter.return',{drawerId:drawer.id,saleId:sale.id,lines:returnLines,review:review.review,reference:'POS-credit-return',reason:'Returned unopened'})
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
  await restore(fresh,await archive(h))
  const recovered=await fresh.api(drawerPath)
  assert.deepEqual(recovered.close,closed.close)
  await shopSetup(fresh)
  const receipt=await fresh.request('/app/counter/receipts/'+refund.id+'/print')
  assert.equal(receipt.status,200)
  assert.match(await receipt.text(),/Total refunded/)
 }finally{await fresh.close()}
}
