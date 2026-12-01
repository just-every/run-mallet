import {createHash} from 'node:crypto'
import {creditAccount} from './credits'
import {depositBalance} from './deposits'
import {binLocation,cashierDrawer,drawerLedger} from './drawer'
import {amount,moveStock,scan,stockBalance} from './inventory'
import {bump,choice,event,expectVersion,fail,find,integer,object,put,rows,text,who,type Context,type Handler,type Row,type State} from './model'
import {lines,price,sumCents,totals,type Line} from './money'
import {counterCreditUsed,manualTenderMethods} from './payments'
import {utcDate} from './receivables'
import {lotRemaining} from './stock-trace'
import {configuredTax} from './tax'

export const counterCommands=['counter.price','counter.tender','counter.sale','counter.return']
type CounterLine=Line&{sku:string;barcode:string;stock?:{itemId:string;lotId:string;reference:string;serial:string;supplierLot:string}}
type Check={number:string;payer:string;bank:string;on:string}
type Credit={kind:'deposit'|'creditNote';sourceId:string;accountId:string}
export type CounterTender={method:string;label:string;amountCents:number;tenderId?:string;clearingAccount?:string;check?:Check;credit?:Credit}
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const counterLots=(s:State,binId:string)=>rows(s,'stockLot').filter(lot=>lot.binId===binId&&lotRemaining(s,lot)>0)

function pricedCart(s:State,drawer:Row,cart:unknown){
 if(!Array.isArray(cart)||!cart.length||cart.length>25)fail('INPUT','Scan 1–25 cart lines.',null,400)
 const bin=find(s,'stockBin',drawer.binId)
 if(binLocation(bin)!==drawer.location)fail('COUNTER_LOCATION','The stock bin moved. Open a drawer for its current location.')
 const quantities=new Map<string,{item:Row;lot?:Row;quantityMilli:number}>()
 const itemQuantities=new Map<string,number>()
 const lots=counterLots(s,bin.id)
 for(const raw of cart){
  const entry=object(raw,'cart line'),item=scan(s,'stockItem',entry.barcode)
  const code=text(entry.lot??'','lot reference or serial',200,true).toLowerCase()
  const exact=code&&lots.find(lot=>lot.itemId===item.id&&lot.id===code)
  const matching=exact?[exact]:code?lots.filter(lot=>lot.itemId===item.id&&[lot.reference,lot.serial,lot.supplierLot].some(value=>value?.toLowerCase()===code)):[]
  if(code&&matching.length!==1)fail('COUNTER_LOT','Choose one available lot using its receiving reference or serial.')
  const lot=matching[0],id=lot?item.id+':'+lot.id:item.id
  const added=amount(entry.quantity),quantityMilli=added+(quantities.get(id)?.quantityMilli??0)
  quantities.set(id,{item,lot,quantityMilli})
  itemQuantities.set(item.id,(itemQuantities.get(item.id)??0)+added)
 }
 const tax=configuredTax(s)
 const items=[...quantities]
 const priced=lines(items.map(([id,{item,lot,quantityMilli}])=>{
  const unitCents=item.retailPriceCents??item.sellCents
  if(unitCents===undefined)fail('COUNTER_PRICE',`Set a retail price for ${item.sku} before selling it.`)
  const balance=stockBalance(s,item.id,bin.id)
  if(itemQuantities.get(item.id)!>balance.availableMilli)fail('STOCK_SHORTAGE',`There is insufficient available stock for ${item.sku} in this bin.`)
  if(lot){
   if((lot.serial&&quantityMilli!==1000)||quantityMilli>lotRemaining(s,lot))fail('COUNTER_LOT','Choose an available quantity from the lot. A serial is one whole unit.')
  }else{
   const traced=lots.filter(l=>l.itemId===item.id).reduce((n,l)=>n+lotRemaining(s,l),0)
   if(quantityMilli>balance.onHandMilli-traced)fail('COUNTER_LOT',`Choose a lot or serial for the tracked stock of ${item.sku}.`)
  }
  return {id,kind:'part',description:item.name,quantity:quantityMilli/1000,unitCents}
 }),tax).map((line,i):CounterLine=>{
  const {item,lot}=items[i][1]
  const stock=lot&&{itemId:item.id,lotId:lot.id,reference:lot.reference,serial:lot.serial,supplierLot:lot.supplierLot}
  return {...line,sku:item.sku,barcode:item.barcode,...(stock?{stock}:{})}
 })
 return {lines:priced,totals:totals(priced),cart:priced.map(line=>({barcode:line.barcode,quantity:line.quantity,...(line.stock?{lot:line.stock.lotId}:{})}))}
}

export function saleQuote(s:State,drawer:Row,cart:unknown){
 const quote=pricedCart(s,drawer,cart)
 const tenderVersions=rows(s,'counterTender').filter(t=>t.active).map(t=>[t.id,t.version]).sort()
 return {...quote,review:digest([drawer.id,quote.lines,tenderVersions])}
}

export function counterCredits(s:State){
 const deposits=rows(s,'deposit').filter(d=>!d.jobId).map(d=>({kind:'deposit' as const,sourceId:d.id,accountId:creditAccount(s,d.accountId),reference:d.reference,availableCents:depositBalance(s,d).unallocatedCents}))
 const notes=rows(s,'creditNote').filter(n=>n.accountId&&(n.destination==='account-credit'||rows(s,'refund').some(r=>r.creditNoteId===n.id&&r.redirect?.destination==='account-credit'))).map(n=>({
  kind:'creditNote' as const,sourceId:n.id,accountId:creditAccount(s,n.accountId),reference:n.number,
  availableCents:n.totals.totalCents-sumCents(rows(s,'payment').filter(p=>p.creditNoteId===n.id).map(p=>p.amountCents))-counterCreditUsed(s,'creditNote',n.id),
 }))
 return [...deposits,...notes].filter(source=>source.availableCents>0)
}

function paperCheck(value:unknown):Check{
 const check=object(value,'paper check')
 return {number:text(check.number,'check number',100),payer:text(check.payer,'check payer'),bank:text(check.bank,'check bank'),on:utcDate(check.on)}
}

function receivedTenders(c:Context,input:unknown,accountId:string|null,totalCents:number):CounterTender[]{
 if(!Array.isArray(input)||input.length>10)fail('INPUT','Provide up to 10 recorded tenders.',null,400)
 const seen=new Set<string>()
 const creditSources=input.some(raw=>object(raw).method==='customer-credit')?counterCredits(c.s):[]
 const tenders=input.map(raw=>{
  const row=object(raw,'tender'),method=choice(row.method,[...manualTenderMethods,'customer-credit'],'recorded tender')
  const amountCents=integer(row.amountCents,'tender amount',1,Number.MAX_SAFE_INTEGER)
  let tender:CounterTender
  if(method==='customer-credit'){
   if(c.actor.role!=='owner')fail('FORBIDDEN','Only the owner allocates existing customer credit.',null,403)
   const source=creditSources.find(x=>x.sourceId===row.sourceId&&x.accountId===accountId)
   if(!source||!source.accountId||amountCents>source.availableCents)fail('CREDIT_AMOUNT','Select available credit belonging to the same customer account.')
   tender={method,amountCents,label:'Customer credit',credit:{kind:source.kind,sourceId:source.sourceId,accountId:source.accountId}}
  }else if(method==='other'){
   const configured=find(c.s,'counterTender',row.tenderId)
   if(!configured.active)fail('COUNTER_TENDER','This manual tender is inactive.')
   tender={method,amountCents,label:configured.name,tenderId:configured.id,clearingAccount:configured.clearingAccount}
  }else{
   tender={method,amountCents,label:method==='cash'?'Cash':'Paper check'}
   if(method==='check'){
    const check=paperCheck(row.check)
    if(rows(c.s,'counterReceipt').some(receipt=>receipt.kind==='sale'&&receipt.tenders.some((t:CounterTender)=>t.check&&t.check.number===check.number&&t.check.payer.toLowerCase()===check.payer.toLowerCase()&&t.check.bank.toLowerCase()===check.bank.toLowerCase()&&t.check.on===check.on)))fail('COUNTER_CHECK','This paper check is already recorded at the counter.')
    tender.check=check
   }
  }
  const key=tender.credit?.sourceId??tender.tenderId??method
  if(seen.has(key))fail('COUNTER_TENDER','Enter each tender or credit source only once.')
  seen.add(key)
  return tender
 })
 if(sumCents(tenders.map(t=>t.amountCents))!==totalCents)fail('COUNTER_TENDER','Recorded tenders must equal the receipt total.')
 return tenders
}

export function returnQuote(s:State,drawer:Row,sale:Row,requested:unknown){
 if(sale.kind!=='sale')fail('COUNTER_RETURN','Choose the original sale receipt.')
 if(sale.location!==drawer.location||binLocation(find(s,'stockBin',sale.binId))!==drawer.location)fail('COUNTER_LOCATION','Use a drawer at the original stock location for this return.')
 if(!Array.isArray(requested)||!requested.length||requested.length>25)fail('INPUT','Choose 1–25 lines to return.',null,400)
 const returned=rows(s,'counterReceipt').filter(r=>r.saleId===sale.id),seen=new Set<string>()
 const returnedLines=requested.map(raw=>{
  const entry=object(raw,'return line'),lineId=text(entry.lineId,'sale line')
  const sold=sale.lines.find((line:CounterLine)=>line.id===lineId) as CounterLine|undefined
  if(!sold||seen.has(lineId))fail('COUNTER_RETURN','Choose each original sale line only once.')
  seen.add(lineId)
  const quantityMilli=amount(entry.quantity)
  if(sold.stock?.serial&&quantityMilli!==1000)fail('COUNTER_LOT','Return a serial as one whole unit.')
  const remainingMilli=sold.quantityMilli-returned.flatMap(r=>r.lines as CounterLine[]).filter(line=>line.id===lineId).reduce((n,line)=>n+line.quantityMilli,0)
  if(quantityMilli>remainingMilli)fail('COUNTER_RETURN','The quantity exceeds the unreturned quantity on the original receipt.')
  // Differences of cumulative prices retain the original rounding across partial returns.
  const before=price({...sold,quantityMilli:remainingMilli}),after=price({...sold,quantityMilli:remainingMilli-quantityMilli})
  return {...sold,quantityMilli,quantity:quantityMilli/1000,subtotalCents:before.subtotalCents-after.subtotalCents,
   salesTaxCents:before.salesTaxCents-after.salesTaxCents,totalCents:before.totalCents-after.totalCents}
 })
 const amounts=totals(returnedLines),order=sale.tenders.map((t:CounterTender,index:number)=>({index,priority:t.credit?0:t.method==='cash'?1:t.method==='check'?3:2})).sort((a:any,b:any)=>a.priority-b.priority)
 let remaining=amounts.totalCents
 const tenders:(CounterTender&{saleTenderIndex:number})[]=[]
 for(const {index} of order){
  const source:CounterTender=sale.tenders[index]
  const refunded=returned.flatMap(r=>r.tenders).filter(t=>t.saleTenderIndex===index).reduce((n,t)=>n+t.amountCents,0)
  const amountCents=Math.min(remaining,source.amountCents-refunded)
  if(amountCents>0){
   const {check:_check,...tender}=source
   tenders.push({...tender,amountCents,saleTenderIndex:index})
   remaining-=amountCents
  }
 }
 if(remaining!==0)fail('COUNTER_TENDER','The return exceeds unrefunded original tender.')
 return {lines:returnedLines,totals:amounts,tenders,review:digest([drawer.id,sale.id,returnedLines,tenders])}
}

export const counter:Handler=(c,command,p)=>{
 if(!counterCommands.includes(command))return
 if(!['owner','admin'].includes(c.actor.role))fail('FORBIDDEN','Only the owner or service advisor operates the retail counter.',null,403)
 if(command==='counter.price'){
  const item=scan(c.s,'stockItem',p.barcode)
  expectVersion(item,p.version)
  const saved=bump(c.s,'stockItem',item,{retailPriceCents:integer(p.unitCents,'retail price')})
  event(c,command,null,item.id,{retailPriceCents:saved.retailPriceCents})
  return saved
 }
 if(command==='counter.tender'){
  if(c.actor.role!=='owner')fail('FORBIDDEN','Only the owner configures manual tender types.',null,403)
  const name=text(p.name,'tender name',80),clearingAccount=text(p.clearingAccount,'deposit or clearing account'),active=p.active
  if(typeof active!=='boolean')fail('INPUT','Choose whether this tender is active.',null,400)
  const prior=p.tenderId?find(c.s,'counterTender',p.tenderId):null
  if(prior)expectVersion(prior,p.version)
  if(rows(c.s,'counterTender').some(t=>t.id!==prior?.id&&t.name.toLowerCase()===name.toLowerCase()))fail('COUNTER_TENDER','This tender name already exists.')
  const fields={name,clearingAccount,active,by:who(c),at:c.now}
  const saved=prior?bump(c.s,'counterTender',prior,fields):put(c.s,'counterTender',fields)
  event(c,command,null,saved.id,{active})
  return saved
 }

 const kind=command==='counter.sale'?'sale':'return'
 const reference=text(p.reference,'unique checkout reference'),review=text(p.review,'reviewed totals')
 const requestHash=digest([kind,p.drawerId,review,kind==='sale'?[p.cart,p.accountId??null,p.tenders]:[p.saleId,p.lines,p.reason,p.check??null],...(p.creditInstruction?[p.creditInstruction]:[])])
 const prior=rows(c.s,'counterReceipt').find(r=>r.reference===reference)
 if(prior){
  if(prior.cashier.id===c.actor.id&&prior.requestHash===requestHash)return prior
  fail('COUNTER_REPLAY','This checkout reference already belongs to different instructions.')
 }
 const drawer=cashierDrawer(c,p.drawerId)
 let quote,accountId:string|null,binId:string,tenders:CounterTender[],saleId:string|null=null,saleNumber:string|null=null,reason:string|null=null
 if(kind==='sale'){
  quote=saleQuote(c.s,drawer,p.cart)
  if(quote.review!==review)fail('COUNTER_REVIEW','Prices or tax changed. Review the cart again.')
  accountId=p.accountId?creditAccount(c.s,text(p.accountId,'customer account')):null
  binId=drawer.binId
  tenders=receivedTenders(c,p.tenders,accountId,quote.totals.totalCents)
 }else{
  const sale=find(c.s,'counterReceipt',p.saleId)
  quote=returnQuote(c.s,drawer,sale,p.lines)
  if(quote.review!==review)fail('COUNTER_REVIEW','The return changed. Review the receipt again.')
  const cashCents=sumCents(quote.tenders.filter(t=>t.method==='cash').map(t=>t.amountCents))
  if(cashCents>drawerLedger(c.s,drawer).expectedCashCents)fail('DRAWER_CASH','The drawer has insufficient expected cash for this refund.')
  if(quote.tenders.some(t=>t.credit)&&c.actor.role!=='owner')fail('FORBIDDEN','Only the owner restores existing customer credit.',null,403)
  accountId=sale.accountId
  binId=sale.binId
  saleId=sale.id
  saleNumber=sale.number
  reason=text(p.reason,'return reason',2000)
  tenders=quote.tenders.map(t=>t.method==='check'?{...t,check:paperCheck(p.check)}:t)
 }
 const creditInstruction=tenders.some(t=>t.credit)?text(p.creditInstruction,'customer instruction for the credit',2000):null
 const number='POS-'+String(rows(c.s,'counterReceipt').length+1).padStart(6,'0')
 const receipt=put(c.s,'counterReceipt',{kind,number,reference,requestHash,drawerId:drawer.id,location:drawer.location,binId,saleId,saleNumber,accountId,reason,
  lines:quote.lines,totals:quote.totals,tenders,creditInstruction,cashier:who(c),at:c.now})
 for(const line of quote.lines){
  const source={kind:'counterReceipt',id:receipt.id,...(line.stock?{lotId:line.stock.lotId}:{})}
  moveStock(c,line.stock?.itemId??line.id,binId,(kind==='sale'?-1:1)*line.quantityMilli,source,kind==='sale'?'Retail checkout':'Retail return')
 }
 bump(c.s,'counterDrawer',drawer,{})
 event(c,command,null,receipt.id,{drawerId:drawer.id,totalCents:receipt.totals.totalCents,saleId})
 return receipt
}
