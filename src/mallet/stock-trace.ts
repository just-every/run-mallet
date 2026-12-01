import {bump,choice,event,expectVersion,fail,find,integer,object,put,rows,text,who,type Handler,type State,type Row} from './model'
import {amount,moveStock,receiptExists,scan,stockBalance} from './inventory'
import {openJob} from './workshop'
export const traceCommands=['stock.catalog','stock.lot','stock.useLot','stock.returnUse']

const speedRatings = ['A1','A2','A3','A4','A5','A6','A7','A8','B','C','D','E','F','G','J','K','L','M','N','P','Q','R','S','T','U','H','V','W','Y','(Y)'] as const
export type TireFitment = {size:string; loadIndex:number; speedRating:typeof speedRatings[number]}

export function tireFitment(value:unknown, label:string):TireFitment {
 const p=object(value,label)
 const size=text(p.size,`${label} size`,32).toUpperCase().replace(/ /g,'')
 if(!/^(?:P|LT)?[1-9]\d{2}\/[1-9]\d{1,2}(?:ZR|R|D|B)[1-9]\d?(?:\.5)?$/.test(size))
  fail('INPUT',`${label} size must be a metric tire size, such as 225/45R17.`,null,400)
 const loadIndex=integer(p.loadIndex,`${label} load index`,0,279)
 const speedRating=choice(text(p.speedRating,`${label} speed rating`,3).toUpperCase(),speedRatings,`${label} speed rating`)
 return {size,loadIndex,speedRating}
}

export const shopLocation=(row:Row)=>row.location??row.locationId??'shop'

// Stock quantities are measured in the item's declared unit, so a pack cannot be priced as one tire.
const stockUnitIsIndividual=(item:Row)=>['each','ea'].includes(String(item.unit??'').toLowerCase())

function availableTires(s:State,itemId:string,location:string) {
 return rows(s,'stockBin').filter(bin=>shopLocation(bin)===location).reduce((total,bin)=>{
  return total+Math.max(0,Math.floor(stockBalance(s,itemId,bin.id).availableMilli/1000))
 },0)
}

export function tireStock(s:State,location:string) {
 return rows(s,'stockItem').filter(item=>item.tireFitment&&stockUnitIsIndividual(item)).flatMap(item=>{
  const available=availableTires(s,item.id,location)
  const {id,version,sku,name,sellCents,tireFitment}=item
  return available?[{id,version,sku,name,sellCents,tireFitment:tireFitment as TireFitment,available}]:[]
 })
}

export function selectTireStock(s:State,job:Row,p:Record<string,any>) {
 const placard=tireFitment(p.placard,'Vehicle placard')
 const itemId=text(p.itemId,'stock tire'),quantity=integer(p.quantity,'Tire count',1,1_000_000)
 if(availableTires(s,itemId,shopLocation(job))<quantity)
  fail('STOCK_SHORTAGE','There are not enough unreserved tires of this SKU in the repair’s shop.')
 const item=find(s,'stockItem',itemId)
 expectVersion(item,p.itemVersion)
 if(!stockUnitIsIndividual(item))fail('TIRE_FITMENT','Choose a tire SKU stocked and priced by the individual tire (each).')
 const tire=tireFitment(item.tireFitment,'Stock tire')
 // ZR is a radial construction marking. Compare the service speed rating separately.
 const size=(fitment:TireFitment)=>fitment.size.replace('ZR','R')
 if(size(tire)!==size(placard))fail('TIRE_FITMENT','The stock tire does not match the vehicle placard size.')
 if(tire.loadIndex<placard.loadIndex)fail('TIRE_FITMENT','The stock tire’s load index is below the vehicle placard minimum.')
 if(speedRatings.indexOf(tire.speedRating)<speedRatings.indexOf(placard.speedRating))
  fail('TIRE_FITMENT','The stock tire’s speed rating is below the vehicle placard minimum.')
 return {item,quantity,snapshot:{itemId:item.id,itemVersion:item.version,sku:item.sku,tire,placard}}
}

export const counterLotDelta=(s:State,lotId:string)=>rows(s,'stockMovement').filter(m=>m.source.kind==='counterReceipt'&&m.source.lotId===lotId).reduce((n,m)=>n+m.deltaMilli,0)
export const lotRemaining=(s:State,lot:Row)=>lot.quantityMilli+counterLotDelta(s,lot.id)+rows(s,'stockLotAdjustment').filter(a=>a.lotId===lot.id).reduce((n,a)=>n+a.deltaMilli,0)-rows(s,'stockUse').filter(u=>u.lotId===lot.id).reduce((n,u)=>n+u.quantityMilli-(u.returns??[]).reduce((m:number,r:any)=>m+r.quantityMilli,0),0)
export function traceReport(s:State,query:string):{lots:Row[],uses:Row[],counterReceipts:Row[]}{
 const q=text(query,'trace search',200,true).toLowerCase(),lots=rows(s,'stockLot').filter(l=>!q||[l.supplier,l.supplierLot,l.serial,l.reference,l.catalog.sku,...l.catalog.crossReferences?.split('\n')??[]].some(v=>String(v??'').toLowerCase().includes(q)))
 const ids=new Set(lots.map(l=>l.id)),uses=rows(s,'stockUse').filter(u=>ids.has(u.lotId)).map(u=>{const job=find(s,'job',u.jobId);return {...u,vehicle:job.asset.label,identifier:job.asset.identifier,customer:job.asset.customerName,repair:job.title}})
 const counterReceipts=rows(s,'counterReceipt').flatMap(r=>r.lines.filter((line:Row)=>ids.has(line.stock?.lotId)).map((line:Row)=>({id:r.id,number:r.number,kind:r.kind,lotId:line.stock.lotId,quantityMilli:line.quantityMilli,at:r.at})))
 return {lots:lots.map(l=>({...l,remainingMilli:lotRemaining(s,l)})),uses,counterReceipts}
}
export const stockTrace:Handler=(c,command,p)=>{
 if(!traceCommands.includes(command))return
 if(!['owner','admin'].includes(c.actor.role))fail('FORBIDDEN','Only the owner or service advisor records stock traceability.',null,403)
 if(command==='stock.returnUse'){
  const use=find(c.s,'stockUse',p.stockUseId),reference=text(p.reference,'unique return reference'),reason=text(p.reason,'inspected saleable return evidence',2000),quantityMilli=amount(p.quantity)
  const prior=rows(c.s,'stockUse').flatMap(u=>(u.returns??[]).map((r:any)=>({...r,useId:u.id}))).find(r=>r.reference===reference)
  if(prior){if(prior.useId===use.id&&prior.quantityMilli===quantityMilli&&prior.reason===reason)return use;fail('DUPLICATE','This return reference already records different facts.')}
  expectVersion(use,p.version)
  if(p.confirm!=='return-to-stock')fail('STOCK_RETURN','Confirm the inspected item is saleable and physically returned. Invoice charges are unchanged.')
  if(rows(c.s,'stockRma').some(r=>r.stockUseId===use.id))fail('STOCK_RETURN','A supplier return already holds this installed part; resolve that custody instead.')
  const returned=(use.returns??[]).reduce((n:number,r:any)=>n+r.quantityMilli,0),lot=find(c.s,'stockLot',use.lotId)
  if(quantityMilli>use.quantityMilli-returned||lot.serial&&quantityMilli!==1000)fail('STOCK_RETURN','Do not return more than the original unreturned use or a fractional serial.')
  const movement=moveStock(c,use.itemId,use.binId,quantityMilli,{kind:'return',id:use.id,lotId:use.lotId,reference},reason)
  const saved=bump(c.s,'stockUse',use,{returns:[...(use.returns??[]),{quantityMilli,reference,reason,movementId:movement.id,by:who(c),at:c.now}]});event(c,command,use.jobId,use.id,{quantityMilli,reference,movementId:movement.id});return saved
 }
 if(command==='stock.catalog'){
  const item=find(c.s,'stockItem',p.itemId);expectVersion(item,p.version)
  const supersededBy=p.supersededBy?text(p.supersededBy,'replacement part'):null
  if(supersededBy){let next=find(c.s,'stockItem',supersededBy),seen=new Set([item.id]);while(next){if(seen.has(next.id))fail('SUPERSESSION_CYCLE','Supersession cannot contain a cycle.');seen.add(next.id);next=next.supersededBy?find(c.s,'stockItem',next.supersededBy):null as any}}
  const changes={name:text(p.name,'part name'),crossReferences:text(p.crossReferences,'supplier/OEM cross-references',4000,true),fitment:text(p.fitment,'declared vehicle fitment',4000,true),costCents:integer(p.costCents,'unit cost',0,100_000_000),sellCents:integer(p.sellCents,'selling price',0,100_000_000),warranty:text(p.warranty,'warranty terms',4000,true),supersededBy,by:who(c),at:c.now}
  const tire=p.tireFitment===undefined?{}:{tireFitment:p.tireFitment===null?null:tireFitment(p.tireFitment,'Stock tire')}
  if(tire.tireFitment&&!stockUnitIsIndividual(item))fail('TIRE_FITMENT','Register tire stock with the unit “each” before declaring fitment.')
  const saved=bump(c.s,'stockItem',item,{...changes,...tire,history:[...(item.history??[]),{...item,history:undefined}]});event(c,command,null,item.id,{version:saved.version});return saved
 }
 if(command==='stock.lot'){
  const item=scan(c.s,'stockItem',p.itemBarcode),bin=scan(c.s,'stockBin',p.binBarcode),quantityMilli=amount(p.quantity),serial=text(p.serial,'serial',200,true),reference=text(p.reference,'receiving reference',200)
  if(serial&&(quantityMilli!==1000||rows(c.s,'stockLot').some(l=>l.serial.toLowerCase()===serial.toLowerCase())))fail('SERIAL_CONFLICT','A serial identifies one whole unit and must not already be received.')
  if(receiptExists(c.s,reference)||rows(c.s,'stockLot').some(l=>l.reference===reference))fail('DUPLICATE','This receiving reference was already recorded.')
  const purchaseReceipt=p.purchaseReceiptId?find(c.s,'purchaseReceipt',p.purchaseReceiptId):null,purchase=purchaseReceipt?find(c.s,'purchaseOrder',purchaseReceipt.purchaseId):null
  if(purchaseReceipt&&(purchaseReceipt.itemId!==item.id||purchaseReceipt.binId!==bin.id||purchase!.supplier!==p.supplier||purchase!.lines.find((l:any)=>l.id===purchaseReceipt.lineId)?.unitCents!==p.unitCostCents||rows(c.s,'stockLot').filter(l=>l.purchaseReceiptId===purchaseReceipt.id&&!l.parentLotId).reduce((n,l)=>n+l.quantityMilli,0)+quantityMilli>purchaseReceipt.quantityMilli))fail('LOT_SCOPE','Identify only untraced physically received PO quantities in the same part, bin and supplier.')
  if(purchaseReceipt&&quantityMilli>stockBalance(c.s,item.id,bin.id).onHandMilli-rows(c.s,'stockLot').filter(l=>l.itemId===item.id&&l.binId===bin.id).reduce((n,l)=>n+lotRemaining(c.s,l),0))fail('LOT_SCOPE','Identify only physically present untraced stock; earlier counts and movements remain authoritative.')
  const lot=put(c.s,'stockLot',{itemId:item.id,binId:bin.id,quantityMilli,serial,reference,...(purchaseReceipt?{purchaseReceiptId:purchaseReceipt.id,purchaseId:purchase!.id}:{}),supplier:text(p.supplier,'supplier'),supplierLot:text(p.supplierLot,'supplier lot',200),unitCostCents:integer(p.unitCostCents,'received unit cost',0,100_000_000),evidence:text(p.evidence,'supplier provenance',4000),catalog:structuredClone(item),by:who(c),at:c.now})
  if(purchaseReceipt){event(c,command,null,lot.id,{purchaseReceiptId:purchaseReceipt.id,quantityMilli});return lot}
  const receipt=put(c.s,'stockReceipt',{itemId:item.id,binId:bin.id,reference,expectedMilli:quantityMilli,quantityMilli,shortageMilli:0,lotId:lot.id,reason:lot.evidence,by:who(c),at:c.now})
  moveStock(c,item.id,bin.id,quantityMilli,{kind:'receipt',id:receipt.id,lotId:lot.id},lot.evidence);event(c,command,null,lot.id,{receiptId:receipt.id,quantityMilli});return lot
 }
 const job=openJob(c,p),actual=job.actuals.find((a:any)=>a.id===p.actualId),lot=find(c.s,'stockLot',p.lotId),quantityMilli=amount(p.quantity),reference=text(p.reference,'trace reference',200)
 if(!actual||actual.kind!=='part')fail('NOT_AUTHORISED','Choose recorded customer-authorized part work on this repair.')
 if(rows(c.s,'stockUse').some(u=>u.reference===reference))fail('DUPLICATE','This trace reference is already retained.')
 const used=rows(c.s,'stockUse').filter(u=>u.jobId===job.id&&u.actualId===actual.id).reduce((n,u)=>n+u.quantityMilli,0)
 if(used+quantityMilli>actual.quantityMilli)fail('QUANTITY_EXCEEDED','Lot usage cannot exceed this authorized actual quantity.')
 if(lot.serial&&quantityMilli!==1000)fail('SERIAL_CONFLICT','Consume a serial as one whole unit.')
 if(quantityMilli>lotRemaining(c.s,lot))fail('LOT_SHORTAGE','This lot has insufficient remaining quantity.')
 if(stockBalance(c.s,lot.itemId,lot.binId).availableMilli<quantityMilli)fail('STOCK_SHORTAGE','Release this repair’s reservation before recording lot usage; other repairs’ reserved stock is protected.')
 const costCents=Number((BigInt(quantityMilli)*BigInt(lot.unitCostCents)+500n)/1000n),use=put(c.s,'stockUse',{jobId:job.id,assetId:job.assetId,actualId:actual.id,estimateId:actual.estimateId,revision:actual.revision,lineId:actual.lineId,lotId:lot.id,itemId:lot.itemId,binId:lot.binId,quantityMilli,costCents,unitCostCents:lot.unitCostCents,reference,reason:text(p.reason,'part and lot identification evidence',2000),by:who(c),at:c.now})
 moveStock(c,lot.itemId,lot.binId,-quantityMilli,{kind:'use',id:use.id,lotId:lot.id},use.reason);event(c,command,job.id,use.id,{lotId:lot.id,quantityMilli});return use
}
