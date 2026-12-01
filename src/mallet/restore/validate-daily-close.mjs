import {canonicalJson} from '@runeditrun/rer/modules/portability'
import {summarizeClose} from '../reports/daily-close-totals.mjs'
import {refuse} from './validate-staged.mjs'

const sourceKinds={
 'invoice-payment':'payment','deposit-allocation':'payment','account-credit-allocation':'payment',
 'deposit-receipt':'deposit','deposit-refund':'deposit','invoice-refund':'refund',
 'stock-variance':'stockCount','core-return':'stockCore','customer-core-credit':'creditNote',
 'supplier-core-credit':'stockSupplierCredit','supplier-return-credit':'stockSupplierCredit'
}
const text=value=>typeof value==='string'&&value.trim().length>0

function totalsByLedgerKey(totals){
 if(!Array.isArray(totals.tenderByMethod)||!Array.isArray(totals.stockVariances))refuse('daily_close_totals')
 const order=(a,b)=>a<b?-1:a>b?1:0
 return {...totals,tenderByMethod:totals.tenderByMethod.toSorted((a,b)=>order(a.method,b.method)),
  stockVariances:totals.stockVariances.toSorted((a,b)=>order(a.itemId,b.itemId)||order(a.binId,b.binId))}
}

function validSource(source){
 if(!source||!Object.hasOwn(sourceKinds,source.kind)||source.recordKind!==sourceKinds[source.kind]||
  !text(source.recordId)||!text(source.key)||!text(source.at)||!Number.isFinite(Date.parse(source.at)))return false
 for(const field of ['jobId','invoiceId','accountId','depositId','paymentId','coreId','creditNoteId','rmaId']){
  if(source[field]!==undefined&&source[field]!==null&&!text(source[field]))return false
 }
 if(source.kind==='stock-variance'){
  return ['itemId','sku','binId','bin','movementId'].every(field=>text(source[field]))&&
   ['expectedMilli','countedMilli','varianceMilli'].every(field=>Number.isSafeInteger(source[field]))&&
   source.countedMilli-source.expectedMilli===source.varianceMilli
 }
 if(source.kind==='core-return')return true
 if(['payment','deposit','refund'].includes(source.recordKind)&&!text(source.method))return false
 return Number.isSafeInteger(source.amountCents)&&source.amountCents>=0
}

export async function validateDailyClose({db,table,rejectIf}){
 const records=table('mallet_records');if(!records)return
 for(const [kind,path] of [['dailyClose','sources'],['dailyCloseCorrection','source']]){
  let after=''
  for(;;){
   const row=await db.prepare(`SELECT id,value FROM ${records} WHERE kind=? AND id>? ORDER BY id LIMIT 1`).bind(kind,after).first()
   if(!row)break
   after=row.id
   const record=JSON.parse(row.value)
   const sources=kind==='dailyClose'?record.sources:[record.source]
   if(!sources.every(validSource)||new Set(sources.map(source=>source.key)).size!==sources.length)refuse('daily_close_source')
   if(kind==='dailyClose'){
    try{new Intl.DateTimeFormat('en-US',{timeZone:record.timeZone}).format(0)}catch{refuse('daily_close_timezone')}
    if(canonicalJson(totalsByLedgerKey(record.totals))!==canonicalJson(totalsByLedgerKey(summarizeClose(sources))))refuse('daily_close_totals')
   }
  }
  const sources=path==='sources'?"json_extract(r.value,'$.sources')":"json_array(json_extract(r.value,'$.source'))"
  await rejectIf('daily_close_source_reference',`SELECT 1 FROM ${records} r,json_each(${sources}) source WHERE r.kind=? AND NOT EXISTS(
   SELECT 1 FROM ${records} target WHERE target.kind=json_extract(source.value,'$.recordKind') AND target.id=json_extract(source.value,'$.recordId'))`,[kind])
 }
}
