export function summarizeClose(sources) {
 const tenders=new Map()
 const variances=new Map()
 let allocatedDepositCents=0,allocatedAccountCreditCents=0,customerCoreCreditCents=0,supplierCoreCreditCents=0,supplierReturnCreditCents=0,coreReturnCount=0
 for(const source of sources){
  switch(source.kind){
   case 'invoice-payment':
   case 'deposit-receipt':
   case 'invoice-refund':
   case 'deposit-refund': {
    const tender=tenders.get(source.method)??{method:source.method,paymentCount:0,paymentCents:0,depositCount:0,depositCents:0,refundCount:0,refundCents:0}
    if(source.kind==='invoice-payment'){tender.paymentCount++;tender.paymentCents+=source.amountCents}
    else if(source.kind==='deposit-receipt'){tender.depositCount++;tender.depositCents+=source.amountCents}
    else {tender.refundCount++;tender.refundCents+=source.amountCents}
    tenders.set(source.method,tender)
    break
   }
   case 'stock-variance': {
    const {itemId,sku,binId,bin,varianceMilli}=source,key=itemId+':'+binId
    const item=variances.get(key)??{itemId,sku,binId,bin,count:0,varianceMilli:0}
    item.count++;item.varianceMilli+=varianceMilli
    variances.set(key,item)
    break
   }
   case 'deposit-allocation': allocatedDepositCents+=source.amountCents;break
   case 'account-credit-allocation': allocatedAccountCreditCents+=source.amountCents;break
   case 'customer-core-credit': customerCoreCreditCents+=source.amountCents;break
   case 'supplier-core-credit': supplierCoreCreditCents+=source.amountCents;break
   case 'supplier-return-credit': supplierReturnCreditCents+=source.amountCents;break
   case 'core-return': coreReturnCount++;break
  }
 }
 const tenderByMethod=[...tenders.values()].sort((a,b)=>a.method.localeCompare(b.method))
  .map(t=>({...t,netTenderCents:t.paymentCents+t.depositCents-t.refundCents}))
 const {paymentCents,depositCents,refundCents,netTenderCents}=tenderByMethod.reduce((sum,t)=>({
  paymentCents:sum.paymentCents+t.paymentCents,depositCents:sum.depositCents+t.depositCents,
  refundCents:sum.refundCents+t.refundCents,netTenderCents:sum.netTenderCents+t.netTenderCents
 }),{paymentCents:0,depositCents:0,refundCents:0,netTenderCents:0})
 const stockVariances=[...variances.values()].sort((a,b)=>a.sku.localeCompare(b.sku)||a.bin.localeCompare(b.bin))
 return {paymentCents,depositCents,refundCents,netTenderCents,tenderByMethod,allocatedDepositCents,allocatedAccountCreditCents,
  stockVariances,customerCoreCreditCents,supplierCoreCreditCents,supplierReturnCreditCents,coreReturnCount}
}
