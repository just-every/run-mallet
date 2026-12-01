import type {Actor} from '../auth'
import {counterCredits,counterLots,returnQuote,saleQuote,type CounterTender} from '../counter'
import {binLocation,drawerLedger,openDrawer} from '../drawer'
import {fail,MalletError,rows,type Row,type State} from '../model'
import type {SalesReport} from '../reports/sales'
import {area,box,e,field,form,hidden,money,select,when} from './common'

const root='/app/counter'
export const counterReceiptUrl=(id:string)=>root+'/receipts/'+encodeURIComponent(id)
export const drawerCloseUrl=(id:string)=>root+'/drawers/'+encodeURIComponent(id)
const usd=(label:string,name:string,value='',required=false)=>field(label,name,'number',value,`min="0" step="0.01"${required?' required':''}`)
const quantity=(label:string,name:string,value:unknown,extra='')=>field(label,name,'number',value,`min="0" step="0.001" ${extra}`)
const usdValue=(cents:number|undefined)=>cents===undefined?'':(cents/100).toFixed(2)
const newReference=()=>crypto.randomUUID()
const back=`<p class="counter-print-hide"><a href="${root}">Retail counter</a></p>`
const get=(action:string,fields:string,label:string)=>`<form method="get" action="${action}">${fields}<button>${e(label)}</button></form>`

export function counterJson(value:string|null,label:string){
 if(!value||value.length>20_000)fail('INPUT',`Provide a valid ${label}.`,null,400)
 try{return JSON.parse(value)}catch{fail('INPUT',`Provide a valid ${label}.`,null,400)}
}
function cents(value:unknown){
 if(typeof value!=='string'||!/^\d+(\.\d{1,2})?$/.test(value))fail('INPUT','Enter a USD amount with at most two decimal places.',null,400)
 return Math.round(Number(value)*100)
}
export function counterFormInput(input:Record<string,any>){
 const check=()=>({number:input.checkNumber,payer:input.checkPayer,bank:input.checkBank,on:input.checkDate})
 switch(input.command){
  case 'drawer.open':input.floatCents=cents(input.floatUsd);break
  case 'drawer.move':input.amountCents=cents(input.movementUsd);break
  case 'drawer.close':
   input.countedCashCents=cents(input.countedCashUsd)
   if(input.countedCheckCount!==undefined)input.countedCheckCount=Number(input.countedCheckCount)
   if(input.countedCheckUsd!==undefined)input.countedCheckCents=cents(input.countedCheckUsd)
   break
  case 'counter.price':input.unitCents=cents(input.retailUsd);break
  case 'counter.tender':input.active=input.active==='yes';break
  case 'counter.sale': {
   input.cart=counterJson(input.cart,'cart')
   const tenders:unknown[]=[]
   for(const [key,value] of Object.entries(input)){
    if(!key.startsWith('tender.')||value==='')continue
    const amountCents=cents(value)
    if(!amountCents)continue
    const method=key.slice(7)
    if(method==='cash')tenders.push({method,amountCents})
    else if(method==='check')tenders.push({method,amountCents,check:check()})
    else if(method==='credit')tenders.push({method:'customer-credit',amountCents,sourceId:input.creditSource})
    else tenders.push({method:'other',amountCents,tenderId:method})
   }
   input.tenders=tenders
   break
  }
  case 'counter.return':
   input.lines=counterJson(input.returnLines,'return lines')
   if(input.checkNumber)input.check=check()
 }
}

export function counterActionBack(command:string,input:Record<string,any>){
 if(command==='counter.sale')return root+'?'+new URLSearchParams({cart:JSON.stringify(input.cart)})
 if(command==='counter.return')return counterReceiptUrl(String(input.saleId))+'/return?'+new URLSearchParams(input.lines.map((l:any)=>['return.'+l.lineId,String(l.quantity)]))
 if(command==='drawer.close'||command==='drawer.move')return drawerCloseUrl(String(input.drawerId))
 return root
}

const checkFields=(label:string)=>`<fieldset><legend>${e(label)}</legend>${field('Check number','checkNumber','text','','maxlength="100"')}${field('Payer','checkPayer')}${field('Bank','checkBank')}${field('Check date','checkDate','date')}</fieldset>`
function amountSummary(total:{subtotalCents:number;salesTaxCents:number;totalCents:number},label='Total'){
 return `<dl><dt>Subtotal</dt><dd>${money(total.subtotalCents)}</dd><dt>Sales tax</dt><dd>${money(total.salesTaxCents)}</dd><dt>${e(label)}</dt><dd><strong>${money(total.totalCents)}</strong></dd></dl>`
}
const lotLabel=(lot?:{serial?:string;supplierLot:string})=>lot?' · '+(lot.serial?'Serial '+lot.serial:'Lot '+lot.supplierLot):''
function lineList(lines:{description:string;sku:string;quantity:number;unitCents:number;subtotalCents:number;stock?:{serial:string;supplierLot:string}}[]){
 return '<ul class="list">'+lines.map(l=>`<li><strong>${e(l.description)}</strong> · ${e(l.sku)}${e(lotLabel(l.stock))} · ${e(l.quantity)} × ${money(l.unitCents)} · ${money(l.subtotalCents)}</li>`).join('')+'</ul>'
}
function tenderList(tenders:CounterTender[]){
 return '<ul class="list">'+tenders.map(t=>`<li>${e(t.label)}${t.check?' #'+e(t.check.number):''} · ${money(t.amountCents)}</li>`).join('')+'</ul>'
}
function stockPrices(s:State,params:URLSearchParams){
 const code=params.get('price')??'',item=rows(s,'stockItem').find(i=>i.barcode.toLowerCase()===code.trim().toLowerCase())
 const lookup=get(root,field('Part barcode for pricing','price','text',code,'required maxlength="100"'),'Find part')
 const edit=item?`<p>${e(item.name)} · ${e(item.sku)}</p>`+form('counter.price',usd('Retail price (USD)','retailUsd',usdValue(item.retailPriceCents??item.sellCents),true),'Save retail price',{barcode:item.barcode,version:item.version}):code?'<p role="alert">Unknown part barcode.</p>':''
 return `<details ${code?'open':''}><summary>Set retail prices</summary>${lookup}${edit}</details>`
}
function tenderSettings(s:State){
 const fields=(t?:Row)=>field('Tender name','name','text',t?.name??'','required maxlength="80"')+
  field('Deposit or clearing account','clearingAccount','text',t?.clearingAccount??'','required maxlength="200"')+
  `<label><input type="checkbox" name="active" value="yes"${!t||t.active?' checked':''}> Active</label>`
 return '<details><summary>Set up manual tender types</summary>'+form('counter.tender',fields(),'Add tender type')+
  rows(s,'counterTender').map(t=>form('counter.tender',fields(t),'Save tender type',{tenderId:t.id,version:t.version})).join('')+'</details>'
}

function checkout(s:State,actor:Actor,drawer:Row,params:URLSearchParams){
 const cart=params.has('cart')?counterJson(params.get('cart'),'cart'):[]
 if(!Array.isArray(cart))fail('INPUT','Provide a valid cart.',null,400)
 const barcode=params.get('barcode')
 const lot=params.get('lot')??'',scanQuantity=Number(params.get('quantity')??1)
 let quote=null,notice=''
 try {
  const wanted=barcode?[...cart,{barcode,quantity:scanQuantity,lot}]:cart
  if(wanted.length)quote=saleQuote(s,drawer,wanted)
 }catch(error){
  if(!(error instanceof MalletError))throw error
  const message=error.code==='TAX_NOT_CONFIGURED'?(actor.staff?'Ask the owner to configure shop tax before taking payment.':'Configure shop tax before taking payment. Enter 0 if sales are exempt.'):error.message
  notice=`<p role="alert">${e(message)}${error.code==='TAX_NOT_CONFIGURED'&&!actor.staff?' <a href="/app/tax">Shop tax</a>.':''}</p>`
  if(barcode&&cart.length){
   try{quote=saleQuote(s,drawer,cart)}catch(priorError){if(!(priorError instanceof MalletError))throw priorError}
  }
 }
 const lots=counterLots(s,drawer.binId)
 const options=lots.map(l=>`<option value="${e(l.serial||l.id)}">${e(l.catalog.sku+lotLabel({serial:l.serial,supplierLot:l.supplierLot})+' · '+l.reference)}</option>`).join('')
 const add=notice+get(root,hidden('cart',JSON.stringify(quote?.cart??cart))+
  field('Scan part barcode','barcode','text',notice?barcode??'':'','required autofocus maxlength="100" autocomplete="off"')+
  quantity('Quantity','quantity',notice?scanQuantity:1,'required')+
  (lots.length?field('Lot reference or serial','lot','text',notice?lot:'','maxlength="200" list="counter-lots"')+`<datalist id="counter-lots">${options}</datalist>`:''),
  'Add to cart')+(notice&&!quote&&cart.length?`<p><a href="${root}">Clear cart</a></p>`:'')
 if(!quote)return box('New sale',add)
 const adjust=quote.cart.map((_,i)=>`<li><a href="${root}?${e(new URLSearchParams({cart:JSON.stringify(quote.cart.filter((_x,index)=>index!==i))}))}">Remove ${e(quote.lines[i].description)}</a></li>`).join('')
 const tenders=usd('Cash (USD)','tender.cash',usdValue(quote.totals.totalCents))+usd('Paper check (USD)','tender.check')+
  '<details><summary>Paper check details</summary>'+checkFields('Received paper check')+'</details>'+
  rows(s,'counterTender').filter(t=>t.active).map(t=>usd(t.name+' (USD)','tender.'+t.id)).join('')
 const accounts=actor.staff?[]:rows(s,'customerAccount').filter(a=>!a.mergedInto)
 const sources=actor.role==='owner'?counterCredits(s):[]
 const customer=accounts.length?select('Customer account','accountId',[['','Walk-in'],...accounts.map(a=>[a.id,a.name] as [string,string])]):''
 const credit=sources.length?select('Customer credit source','creditSource',[['','Choose credit'],...sources.map(source=>[source.sourceId,`${accounts.find(a=>a.id===source.accountId)?.name} · ${source.reference} · ${money(source.availableCents)} available`] as [string,string])])+usd('Customer credit (USD)','tender.credit')+area('Customer instruction for the credit','creditInstruction','','maxlength="2000"'):''
 return box('Review sale',lineList(quote.lines)+amountSummary(quote.totals)+`<ul class="list">${adjust}</ul>`+add+
  form('counter.sale','<p>Enter the amounts received. For a split payment, enter each tender’s share of the total.</p>'+tenders+customer+credit,'Record sale and view receipt',
   {drawerId:drawer.id,cart:JSON.stringify(quote.cart),review:quote.review,reference:newReference()}))
}

export function returnPage(s:State,actor:Actor,sale:Row,params:URLSearchParams){
 const drawer=openDrawer(s,actor.id)
 if(!drawer)return back+box('Open a drawer to record a return','')
 const returned=rows(s,'counterReceipt').filter(r=>r.saleId===sale.id)
 const remaining=sale.lines.map((line:Row)=>({line,quantity:(line.quantityMilli-returned.flatMap(r=>r.lines).filter(l=>l.id===line.id).reduce((n,l)=>n+l.quantityMilli,0))/1000}))
 const fields=remaining.filter((entry:{quantity:number})=>entry.quantity>0).map(({line,quantity:available}:{line:Row;quantity:number})=>quantity(`${line.description}${lotLabel(line.stock)} (up to ${available})`,'return.'+line.id,'',`max="${e(available)}"`)).join('')
 const lines=[...params.entries()].filter(([key,value])=>key.startsWith('return.')&&value!==''&&value!=='0').map(([key,value])=>({lineId:key.slice(7),quantity:Number(value)}))
 const quote=lines.length?returnQuote(s,drawer,sale,lines):null
 const ownerRequired=actor.role!=='owner'&&quote?.tenders.some(t=>t.credit)
 const review=ownerRequired?box('Owner confirmation required','<p>The owner must record the return of existing customer credit.</p>'):quote?box('Review return',lineList(quote.lines)+amountSummary(quote.totals,'Refund total')+tenderList(quote.tenders)+
  form('counter.return',area('Reason for return','reason','','required maxlength="2000"')+(quote.tenders.some(t=>t.method==='check')?checkFields('Issued refund check'):'')+
   (quote.tenders.some(t=>t.credit)?area('Customer instruction for the credit','creditInstruction','','required maxlength="2000"'):''),
   'Record return and view receipt',{saleId:sale.id,drawerId:drawer.id,review:quote.review,returnLines:JSON.stringify(lines),reference:newReference()})):''
 return `<div class="narrow">${back}${box('Original sale '+sale.number,lineList(sale.lines)+amountSummary(sale.totals)+
  (fields?get(counterReceiptUrl(sale.id)+'/return',fields,'Review quantities'):'<p>Every item on this sale has been returned.</p>'))}${review}</div>`
}

export function counterPage(s:State,actor:Actor,params:URLSearchParams){
 const drawer=openDrawer(s,actor.id),bins=rows(s,'stockBin')
 const open=bins.length?form('drawer.open',select('Stock bin','binId',bins.map(bin=>[bin.id,`${bin.code} · ${binLocation(bin)}`]))+
  usd('Opening cash float (USD)','floatUsd','',true),'Open drawer'):actor.staff?'<p>Ask the owner to register a stock bin for your shop.</p>':'<p><a href="/app/inventory">Register a stock bin</a> to open a drawer.</p>'
 const close=drawer?box('Open drawer',`<p>${e(drawer.cashier.name)} · ${e(drawer.location)} · Opened ${when(drawer.openedAt)}</p><p><a href="${drawerCloseUrl(drawer.id)}">Cash movements and close</a></p>`):box('Open a drawer',open)
 const search=params.get('receipt')?.trim().toUpperCase()??''
 const receipts=rows(s,'counterReceipt').filter(r=>!search||r.number===search).sort((a,b)=>b.number.localeCompare(a.number)).slice(0,15)
 const history=box('Receipts and returns',get(root,field('Receipt number','receipt','text',search,'placeholder="POS-000001"'),'Find receipt')+
  '<ul class="list">'+(receipts.map(r=>`<li><a href="${counterReceiptUrl(r.id)}">${e(r.number)}</a> · ${r.kind==='sale'?'Sale':'Return'} · ${money(r.totals.totalCents)} · ${e(r.location)}</li>`).join('')||'<li>No matching receipts.</li>')+'</ul>')
 const closes=rows(s,'counterDrawer').filter(d=>d.close).sort((a,b)=>b.close.at.localeCompare(a.close.at)).slice(0,15)
 const historyClose=closes.length?box('Recent drawer closes','<ul class="list">'+closes.map(d=>`<li><a href="${drawerCloseUrl(d.id)}">${e(d.cashier.name)} · ${e(d.location)} · ${when(d.close.at)}</a></li>`).join('')+'</ul>'):''
 const inventory=actor.staff?'':'<a href="/app/inventory">Stock &amp; receiving</a> · '
 return `<p>${inventory}<a href="${root}/sales">Daily counter sales</a></p><div class="grid wide-left"><div class="stack">${drawer?checkout(s,actor,drawer,params):''}${history}</div><div class="stack">${close}${actor.staff?'':stockPrices(s,params)}${actor.role==='owner'?tenderSettings(s):''}${historyClose}</div></div>`
}

export function receiptPage(receipt:Row,printing:boolean){
 const actions=printing?'<p class="counter-print-hide">Use your browser’s Print command to print or save this receipt as a PDF.</p>':
  `<p class="counter-print-hide"><a href="${counterReceiptUrl(receipt.id)}/print">Print receipt</a>${receipt.kind==='sale'?` · <a href="${counterReceiptUrl(receipt.id)}/return">Return items</a>`:''}</p>`
 const source=receipt.saleId?`<p>Original sale <a href="${counterReceiptUrl(receipt.saleId)}">${e(receipt.saleNumber)}</a></p>`:''
 return `<div class="narrow">${back}${box(receipt.number,`<p>${e(receipt.location)} · ${when(receipt.at)} · Cashier ${e(receipt.cashier.name)}</p>${source}${lineList(receipt.lines)}${amountSummary(receipt.totals,receipt.kind==='sale'?'Total paid':'Total refunded')}${tenderList(receipt.tenders)}${actions}`)}</div>`
}

export function drawerPage(s:State,actor:Actor,drawer:Row,printing:boolean){
 const ledger=drawer.close??drawerLedger(s,drawer),close=drawer.close
 const summary=`<dl><dt>Opening float</dt><dd>${money(drawer.floatCents)}</dd><dt>Paid in</dt><dd>${money(ledger.paidInCents)}</dd><dt>Paid out</dt><dd>${money(ledger.paidOutCents)}</dd><dt>Cash sales</dt><dd>${money(ledger.cashSalesCents)}</dd><dt>Cash refunds</dt><dd>${money(ledger.cashRefundsCents)}</dd><dt>Expected cash</dt><dd>${money(ledger.expectedCashCents)}</dd></dl>`
 const tenders='<ul class="list">'+ledger.tenders.map((t:{label:string;receivedCount:number;receivedCents:number;refundedCount:number;refundedCents:number})=>`<li>${e(t.label)} · Received ${t.receivedCount} / ${money(t.receivedCents)} · Refunded ${t.refundedCount} / ${money(t.refundedCents)}</li>`).join('')+'</ul>'
 const checks='<ul class="list">'+ledger.checks.map((c:{number:string;payer:string;bank:string;on:string;amountCents:number;receiptNumber:string})=>`<li>Check #${e(c.number)} · ${e(c.payer)} · ${e(c.bank)} · ${e(c.on)} · ${money(c.amountCents)} · ${e(c.receiptNumber)}</li>`).join('')+'</ul>'
 const movements='<ul class="list">'+ledger.movements.map((m:Row)=>`<li>${m.direction==='in'?'Paid in':'Paid out'} · ${money(m.amountCents)} · ${e(m.reason)} · ${when(m.at)}</li>`).join('')+'</ul>'
 const countChecks=ledger.checks.length?field('Counted checks','countedCheckCount','number','','min="0" required')+usd('Counted check total (USD)','countedCheckUsd','',true):''
 const forms=drawer.cashier.id===actor.id?form('drawer.move',select('Direction','direction',[['in','Paid in'],['out','Paid out']])+
  usd('Cash movement (USD)','movementUsd','',true)+area('Movement reason','reason','','required maxlength="2000"'),'Record cash movement',{drawerId:drawer.id,version:drawer.version})+
  form('drawer.close',usd('Counted drawer cash (USD)','countedCashUsd','',true)+countChecks+area('Reason for any variance','reason','','maxlength="2000"'),'Close drawer and create deposit batch',{drawerId:drawer.id,version:drawer.version}):''
 const batch=close?box('Bank deposit batch',`<dl><dt>Cash deposit</dt><dd>${money(close.deposit.cashCents)}</dd><dt>Check deposit</dt><dd>${money(close.deposit.checkCents)} · ${e(close.deposit.checkCount)} checks</dd><dt>Total deposit</dt><dd>${money(close.deposit.totalCents)}</dd></dl>${checks}`+
  (printing?'<p class="counter-print-hide">Use your browser’s Print command to print or save the deposit slip.</p>':`<p class="counter-print-hide"><a href="${drawerCloseUrl(drawer.id)}/print">Print deposit slip</a></p>`)):''
 const balances=close?`<dl><dt>Counted cash</dt><dd>${money(close.countedCashCents)}</dd><dt>Over / short</dt><dd>${money(close.varianceCents)}</dd><dt>Float kept</dt><dd>${money(close.retainedFloatCents)}</dd></dl><p>${e(close.reason)}</p>`:''
 return `<div class="narrow">${back}${box(`${drawer.cashier.name} · ${drawer.location}`,`<p>Opened ${when(drawer.openedAt)}${close?' · Closed '+when(close.at):''}</p>`+summary+balances+tenders+movements+(close?'':checks+forms))}${batch}</div>`
}

export function dailyCounterPage(report:SalesReport){
 const {counter,period}=report
 const filter=get(root+'/sales',field('From','from','date',period.from,'required')+field('To','to','date',period.to,'required'),'Show sales')
 const sources='<ul class="list">'+counter.sources.map(r=>`<li><a href="${counterReceiptUrl(r.id)}">${e(r.number)}</a> · ${r.kind==='sale'?'Sale':'Return'} · ${e(r.location)} · ${money(r.totalCents)}</li>`).join('')+'</ul>'
 return `<div class="narrow">${back}${box('Sales and returns',filter+`<p>${e(counter.saleCount)} sales · ${e(counter.returnCount)} returns · ${e(period.timeZone)}</p>`+amountSummary(counter,'Net sales including tax')+sources)}</div>`
}
