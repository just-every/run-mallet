import {bump,choice,event,expectVersion,fail,find,integer,object,put,rows,text,who,type Context,type Handler,type State,type Row} from './model'
import {amount,moveStock,receiptExists,scan,stockBalance} from './inventory'
import {openJob} from './workshop'
import {assetType} from './asset-types'
export const traceCommands=['stock.catalog','stock.lot','stock.useLot','stock.returnUse','stock.recordTires']

export const tirePositions = ['Front left', 'Front right', 'Rear left', 'Rear right'] as const
type TireWheel = {position: typeof tirePositions[number]; tin: string; lot: string}
type TireSet = Row & {jobId: string; saleDate: string; wheels: TireWheel[]}

export function tireTin(raw: string) {
 const tin = raw.replace(/\s/g, '').replace(/^DOT/i, '')
 // 49 CFR 574.5: legacy codes have 3–8 ID symbols; current retreads have 3
 // and current new tires have 9. Each ends with four week/year digits.
 if (!/^[ABCDEFHJKLMNPRTUVWXY0-9]{3,9}(?:0[1-9]|[1-4][0-9]|5[0-3])[0-9]{2}$/i.test(tin)) return null
 return tin.toUpperCase()
}

export function installedTires(s: State, jobId: string) {
 return (s.records.stockTireSet as TireSet[] | undefined)?.find(set => set.jobId === jobId)
}

export function tireRepair(job: Row) {
 return assetType(job.asset) === 'vehicle' && !['canceled', 'lost'].includes(job.status)
}

function recordTires(c: Context, p: any) {
 const job = find(c.s, 'job', p.jobId)
 if (!tireRepair(job)) fail('TIRE_REPAIR', 'Choose a vehicle repair to record installed tires.')
 const previous = installedTires(c.s, job.id)
 const version = integer(p.version, 'version', 0, Number.MAX_SAFE_INTEGER)
 if (version !== (previous?.version ?? 0)) fail('VERSION', 'This record changed. Refresh before continuing.')

 const saleDate = text(p.saleDate, 'sale date', 10)
 if (!/^\d{4}-\d{2}-\d{2}$/.test(saleDate) || !Number.isFinite(Date.parse(saleDate)) || new Date(saleDate).toISOString().slice(0, 10) !== saleDate) {
  fail('INPUT', 'Enter a valid sale date.', null, 400)
 }
 if (!Array.isArray(p.wheels) || !p.wheels.length || p.wheels.length > tirePositions.length) {
  fail('INPUT', 'Choose the installed wheel positions.', null, 400)
 }
 const wheels: TireWheel[] = p.wheels.map((value: unknown) => {
  const wheel = object(value, 'wheel')
  return {
   position: choice(wheel.position, tirePositions, 'wheel position'),
   tin: text(typeof wheel.tin === 'string' ? wheel.tin.trim() : wheel.tin, 'DOT tire identification number', 100, true),
   lot: text(wheel.lot, 'supplier lot', 200, true),
  }
 })
 if (new Set(wheels.map(wheel => wheel.position)).size !== wheels.length) {
  fail('INPUT', 'Record each installed wheel position once.', null, 400)
 }
 wheels.sort((a, b) => tirePositions.indexOf(a.position) - tirePositions.indexOf(b.position))
 const fields = {jobId: job.id, saleDate, wheels, by: who(c), at: c.now}
 const saved = previous ? bump(c.s, 'stockTireSet', previous, fields) : put(c.s, 'stockTireSet', fields)
 event(c, 'stock.recordTires', job.id, saved.id, {revision: saved.version, wheelCount: wheels.length})
 return saved
}

export function tireRecall(s: State, query: string) {
 const lot = text(query.trim(), 'tire recall search', 200, true).toLowerCase()
 if (!lot) return []
 const tin = tireTin(query)
 const assets = new Map(rows(s, 'asset').map(asset => [asset.id, asset]))
 const jobs = new Map(rows(s, 'job').map(job => [job.id, job]))
 return ((s.records.stockTireSet ?? []) as TireSet[]).flatMap(set => {
  const matching = set.wheels.filter(wheel => (tin && tireTin(wheel.tin) === tin) || wheel.lot.toLowerCase() === lot)
  const job = jobs.get(set.jobId)
  if (!matching.length || !job) return []
  const asset = assets.get(job.assetId)
  return [{jobId: job.id, title: job.title, vehicle: job.asset.label, identifier: job.asset.identifier,
   customer: asset?.privacyErasedAt ? 'Erased customer' : job.asset.customerName, saleDate: set.saleDate, wheels: matching}]
 })
}
export const lotRemaining=(s:State,lot:Row)=>lot.quantityMilli+rows(s,'stockLotAdjustment').filter(a=>a.lotId===lot.id).reduce((n,a)=>n+a.deltaMilli,0)-rows(s,'stockUse').filter(u=>u.lotId===lot.id).reduce((n,u)=>n+u.quantityMilli-(u.returns??[]).reduce((m:number,r:any)=>m+r.quantityMilli,0),0)
export function traceReport(s:State,query:string):{lots:Row[],uses:Row[]}{
 const q=text(query,'trace search',200,true).toLowerCase(),lots=rows(s,'stockLot').filter(l=>!q||[l.supplier,l.supplierLot,l.serial,l.reference,l.catalog.sku,...l.catalog.crossReferences?.split('\n')??[]].some(v=>String(v??'').toLowerCase().includes(q)))
 const ids=new Set(lots.map(l=>l.id)),uses=rows(s,'stockUse').filter(u=>ids.has(u.lotId)).map(u=>{const job=find(s,'job',u.jobId);return {...u,vehicle:job.asset.label,identifier:job.asset.identifier,customer:job.asset.customerName,repair:job.title}})
 return {lots:lots.map(l=>({...l,remainingMilli:lotRemaining(s,l)})),uses}
}
export const stockTrace:Handler=(c,command,p)=>{
 if(!traceCommands.includes(command))return
 if(!['owner','admin'].includes(c.actor.role))fail('FORBIDDEN','Only the owner or service advisor records stock traceability.',null,403)
 if(command==='stock.recordTires')return recordTires(c,p)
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
  const saved=bump(c.s,'stockItem',item,{...changes,history:[...(item.history??[]),{...item,history:undefined}]});event(c,command,null,item.id,{version:saved.version});return saved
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
