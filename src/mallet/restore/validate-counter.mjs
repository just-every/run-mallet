// The retail ledger is portable with its source receipts, stock and customer credit.
export async function validateCounter({table,rejectIf}){
 const records=table('mallet_records')
 if(!records)return
 const j=(field,alias='r')=>`json_extract(${alias}.value,'$.${field}')`
 const type=(field,alias='r')=>`json_type(${alias}.value,'$.${field}')`
 const check=(kind,code,invalid)=>rejectIf('counter_'+code,`SELECT 1 FROM ${records} r WHERE r.kind='${kind}' AND (${invalid})`)
 const ref=(kind,id,extra='')=>`EXISTS(SELECT 1 FROM ${records} target WHERE target.kind='${kind}' AND target.id=${id} ${extra})`
 const validCents=(field,alias='r')=>`(${type(field,alias)} IS 'integer' AND ${j(field,alias)} BETWEEN 0 AND 9007199254740991)`
 const text=(field,alias='r')=>`(${type(field,alias)} IS 'text' AND length(trim(${j(field,alias)}))>0)`
 const sum=(path,field)=>`(SELECT COALESCE(sum(json_extract(entry.value,'$.${field}')),0) FROM json_each(r.value,'$.${path}') entry)`
 await check('counterTender','tender',`NOT ${text('name')} OR NOT ${text('clearingAccount')} OR ${type('active')} NOT IN ('true','false') OR ${type('active')} IS NULL`)
 await check('counterDrawer','drawer',`NOT ${ref('stockBin',j('binId'))} OR NOT ${validCents('floatCents')} OR NOT ${text('location')} OR NOT ${text('cashier.id')} OR julianday(${j('openedAt')}) IS NULL OR
  (${j('close')} IS NOT NULL AND (${type('close')} IS NOT 'object' OR ${j('close.by.id')} IS NOT ${j('cashier.id')} OR julianday(${j('close.at')}) IS NULL OR
   NOT ${validCents('close.countedCashCents')} OR NOT ${validCents('close.expectedCashCents')} OR NOT ${validCents('close.retainedFloatCents')} OR
   ${j('close.varianceCents')} IS NOT (${j('close.countedCashCents')}-${j('close.expectedCashCents')}) OR
   ${j('close.retainedFloatCents')} IS NOT min(${j('floatCents')},${j('close.countedCashCents')}) OR
   ${j('close.deposit.cashCents')} IS NOT (${j('close.countedCashCents')}-${j('close.retainedFloatCents')}) OR
   ${type('close.deposit.checks')} IS NOT 'array' OR ${j('close.deposit.checkCount')} IS NOT json_array_length(r.value,'$.close.deposit.checks') OR
   ${j('close.deposit.checkCents')} IS NOT ${sum('close.deposit.checks','amountCents')} OR
   ${j('close.deposit.totalCents')} IS NOT (${j('close.deposit.cashCents')}+${j('close.deposit.checkCents')})))`)
 await check('drawerMovement','movement',`NOT ${validCents('amountCents')} OR ${j('amountCents')}<=0 OR ${j('direction')} IS NULL OR ${j('direction')} NOT IN ('in','out') OR
  NOT ${ref('counterDrawer',j('drawerId'),`AND ${j('cashier.id','target')}=${j('by.id')}`)} OR NOT ${text('reason')} OR julianday(${j('at')}) IS NULL`)
 const receiptDrawer=ref('counterDrawer',j('drawerId'),`AND ${j('cashier.id','target')}=${j('cashier.id')} AND ${j('location','target')}=${j('location')}`)
 const sale=ref('counterReceipt',j('saleId'),`AND ${j('kind','target')}='sale' AND ${j('binId','target')}=${j('binId')} AND ${j('number','target')}=${j('saleNumber')}`)
 await check('counterReceipt','receipt',`NOT ${receiptDrawer} OR NOT ${ref('stockBin',j('binId'))} OR NOT ${text('number')} OR NOT ${text('reference')} OR NOT ${text('requestHash')} OR julianday(${j('at')}) IS NULL OR
  ${j('kind')} IS NULL OR ${j('kind')} NOT IN ('sale','return') OR (${j('kind')}='return' AND NOT ${sale}) OR
  ${type('lines')} IS NOT 'array' OR json_array_length(r.value,'$.lines') NOT BETWEEN 1 AND 25 OR ${type('tenders')} IS NOT 'array' OR
  ${['subtotalCents','salesTaxCents','totalCents'].map(field=>`NOT ${validCents('totals.'+field)} OR ${j('totals.'+field)} IS NOT ${sum('lines',field)}`).join(' OR ')} OR
  ${j('totals.totalCents')} IS NOT ${sum('tenders','amountCents')} OR
  EXISTS(SELECT 1 FROM json_each(r.value,'$.lines') line WHERE
   ${type('quantityMilli','line')} IS NOT 'integer' OR ${j('quantityMilli','line')}<=0 OR
   NOT EXISTS(SELECT 1 FROM ${records} m WHERE m.kind='stockMovement' AND ${j('source.kind','m')}='counterReceipt' AND ${j('source.id','m')}=r.id
    AND ${j('itemId','m')}=${j('id','line')} AND ${j('binId','m')}=${j('binId')} AND
    ${j('deltaMilli','m')}=CASE WHEN ${j('kind')}='sale' THEN -${j('quantityMilli','line')} ELSE ${j('quantityMilli','line')} END)) OR
  EXISTS(SELECT 1 FROM json_each(r.value,'$.tenders') tender WHERE
   NOT ${validCents('amountCents','tender')} OR ${j('amountCents','tender')}<=0 OR NOT ${text('label','tender')} OR
   ${j('method','tender')} IS NULL OR ${j('method','tender')} NOT IN ('cash','check','other','customer-credit') OR
   (${j('method','tender')}='other' AND NOT ${ref('counterTender',j('tenderId','tender'))}) OR
   (${j('method','tender')}='check' AND (NOT ${text('check.number','tender')} OR NOT ${text('check.payer','tender')} OR NOT ${text('check.bank','tender')} OR julianday(${j('check.on','tender')}) IS NULL)) OR
   (${j('method','tender')}='customer-credit' AND NOT EXISTS(SELECT 1 FROM ${records} credit WHERE credit.kind IN ('deposit','creditNote') AND credit.kind=${j('credit.kind','tender')} AND credit.id=${j('credit.sourceId','tender')})))`)
 await rejectIf('counter_duplicate_receipt',`SELECT 1 FROM ${records} r WHERE kind='counterReceipt' GROUP BY ${j('reference')} HAVING count(*)>1`)
}
