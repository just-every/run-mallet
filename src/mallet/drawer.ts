import {bump,choice,event,expectVersion,fail,find,integer,put,rows,text,who,type Context,type Handler,type Row,type State} from './model'
import {sumCents,totals} from './money'

export const drawerCommands=['drawer.open','drawer.move','drawer.close']
export const binLocation=(bin:Row)=>bin.location??bin.locationId??'shop'
export const openDrawer=(s:State,cashierId:string)=>rows(s,'counterDrawer').find(d=>d.cashier.id===cashierId&&!d.close)

export function cashierDrawer(c:Context,id:unknown){
 const drawer=find(c.s,'counterDrawer',id)
 if(drawer.cashier.id!==c.actor.id)fail('DRAWER_CASHIER','Only this drawer’s cashier can record activity or close it.',null,403)
 if(drawer.close)fail('DRAWER_CLOSED','This drawer has already closed.')
 return drawer
}

export function drawerLedger(s:State,drawer:Row){
 const receipts=rows(s,'counterReceipt').filter(r=>r.drawerId===drawer.id)
 const movements=rows(s,'drawerMovement').filter(m=>m.drawerId===drawer.id)
 const tenders=new Map<string,{method:string;label:string;receivedCount:number;receivedCents:number;refundedCount:number;refundedCents:number}>()
 const checks:{receiptId:string;receiptNumber:string;number:string;payer:string;bank:string;on:string;amountCents:number}[]=[]
 for(const receipt of receipts)for(const tender of receipt.tenders){
  const key=tender.tenderId??tender.method
  const group=tenders.get(key)??{method:tender.method,label:tender.label,receivedCount:0,receivedCents:0,refundedCount:0,refundedCents:0}
  if(receipt.kind==='sale'){
   group.receivedCount++
   group.receivedCents=sumCents([group.receivedCents,tender.amountCents])
   if(tender.method==='check')checks.push({receiptId:receipt.id,receiptNumber:receipt.number,...tender.check,amountCents:tender.amountCents})
  }else{
   group.refundedCount++
   group.refundedCents=sumCents([group.refundedCents,tender.amountCents])
  }
  tenders.set(key,group)
 }
 const paidInCents=sumCents(movements.filter(m=>m.direction==='in').map(m=>m.amountCents))
 const paidOutCents=sumCents(movements.filter(m=>m.direction==='out').map(m=>m.amountCents))
 const cashSalesCents=tenders.get('cash')?.receivedCents??0,cashRefundsCents=tenders.get('cash')?.refundedCents??0
 const expectedCashCents=sumCents([drawer.floatCents,paidInCents,-paidOutCents,cashSalesCents,-cashRefundsCents])
 return {paidInCents,paidOutCents,cashSalesCents,cashRefundsCents,expectedCashCents,tenders:[...tenders.values()],checks,
  sales:totals(receipts.map(r=>signedReceiptTotals(r))),
  movements,receipts:receipts.map(r=>({id:r.id,number:r.number,kind:r.kind,totalCents:r.totals.totalCents}))}
}

export function signedReceiptTotals(receipt:Row){
 const sign=receipt.kind==='return'?-1:1
 const {subtotalCents,salesTaxCents,totalCents}=receipt.totals
 return {subtotalCents:sign*subtotalCents,salesTaxCents:sign*salesTaxCents,totalCents:sign*totalCents}
}

export const drawers:Handler=(c,command,p)=>{
 if(!drawerCommands.includes(command))return
 if(!['owner','admin'].includes(c.actor.role))fail('FORBIDDEN','Only the owner or service advisor operates the counter drawer.',null,403)
 if(command==='drawer.open'){
  if(openDrawer(c.s,c.actor.id))fail('DRAWER_OPEN','Close your current drawer before opening another.')
  const bin=find(c.s,'stockBin',p.binId)
  const drawer=put(c.s,'counterDrawer',{cashier:who(c),location:binLocation(bin),binId:bin.id,floatCents:integer(p.floatCents,'opening cash float'),openedAt:c.now,close:null})
  event(c,command,null,drawer.id,{location:drawer.location,floatCents:drawer.floatCents})
  return drawer
 }
 const drawer=cashierDrawer(c,p.drawerId)
 expectVersion(drawer,p.version)
 const ledger=drawerLedger(c.s,drawer)
 if(command==='drawer.move'){
  const direction=choice(p.direction,['in','out'],'cash movement'),amountCents=integer(p.amountCents,'cash amount',1)
  if(direction==='out'&&amountCents>ledger.expectedCashCents)fail('DRAWER_CASH','This paid-out exceeds expected cash in the drawer.')
  const movement=put(c.s,'drawerMovement',{drawerId:drawer.id,direction,amountCents,reason:text(p.reason,'cash movement reason',2000),by:who(c),at:c.now})
  bump(c.s,'counterDrawer',drawer,{})
  event(c,command,null,movement.id,{drawerId:drawer.id,direction,amountCents})
  return movement
 }
 const countedCashCents=integer(p.countedCashCents,'counted drawer cash')
 const checkCents=sumCents(ledger.checks.map(check=>check.amountCents))
 if(ledger.checks.length||p.countedCheckCount!==undefined||p.countedCheckCents!==undefined){
  const count=integer(p.countedCheckCount,'counted checks')
  const cents=integer(p.countedCheckCents,'counted check total')
  if(count!==ledger.checks.length||cents!==checkCents)fail('DRAWER_CHECKS','Match the physical check count and total against the listed checks before closing.')
 }
 const varianceCents=countedCashCents-ledger.expectedCashCents
 const reason=text(p.reason,'variance reason',2000,varianceCents===0)
 const retainedFloatCents=Math.min(countedCashCents,drawer.floatCents)
 const cashCents=countedCashCents-retainedFloatCents
 const deposit={cashCents,checkCents,totalCents:sumCents([cashCents,checkCents]),checkCount:ledger.checks.length,checks:ledger.checks}
 const saved=bump(c.s,'counterDrawer',drawer,{close:{...ledger,countedCashCents,countedCheckCount:deposit.checkCount,countedCheckCents:checkCents,varianceCents,reason,retainedFloatCents,deposit,by:who(c),at:c.now}})
 event(c,command,null,drawer.id,{countedCashCents,varianceCents,cashCents,checkCents})
 return saved
}
