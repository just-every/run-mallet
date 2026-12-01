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
   (${type('close.countedCheckCount')} IS NOT NULL AND ${j('close.countedCheckCount')} IS NOT ${j('close.deposit.checkCount')}) OR
   (${type('close.countedCheckCents')} IS NOT NULL AND ${j('close.countedCheckCents')} IS NOT ${j('close.deposit.checkCents')}) OR
   ${j('close.deposit.totalCents')} IS NOT (${j('close.deposit.cashCents')}+${j('close.deposit.checkCents')})))`)
 await check('drawerMovement','movement',`NOT ${validCents('amountCents')} OR ${j('amountCents')}<=0 OR ${j('direction')} IS NULL OR ${j('direction')} NOT IN ('in','out') OR
  NOT ${ref('counterDrawer',j('drawerId'),`AND ${j('cashier.id','target')}=${j('by.id')}`)} OR NOT ${text('reason')} OR julianday(${j('at')}) IS NULL`)
 const receiptDrawer=ref('counterDrawer',j('drawerId'),`AND ${j('cashier.id','target')}=${j('cashier.id')} AND ${j('location','target')}=${j('location')}`)
 const sale=ref('counterReceipt',j('saleId'),`AND ${j('kind','target')}='sale' AND ${j('binId','target')}=${j('binId')} AND ${j('number','target')}=${j('saleNumber')}`)
 await check('counterReceipt','receipt',`NOT ${receiptDrawer} OR NOT ${ref('stockBin',j('binId'))} OR NOT ${text('number')} OR NOT ${text('reference')} OR NOT ${text('requestHash')} OR julianday(${j('at')}) IS NULL OR
  ${j('kind')} IS NULL OR ${j('kind')} NOT IN ('sale','return') OR (${j('kind')}='return' AND NOT ${sale}) OR
  (${j('accountId')} IS NOT NULL AND NOT ${ref('customerAccount',j('accountId'))}) OR
  (${j('creditInstruction')} IS NOT NULL AND NOT ${text('creditInstruction')}) OR
  ${type('lines')} IS NOT 'array' OR json_array_length(r.value,'$.lines') NOT BETWEEN 1 AND 25 OR ${type('tenders')} IS NOT 'array' OR
  ${['subtotalCents','salesTaxCents','totalCents'].map(field=>`NOT ${validCents('totals.'+field)} OR ${j('totals.'+field)} IS NOT ${sum('lines',field)}`).join(' OR ')} OR
  ${j('totals.totalCents')} IS NOT ${sum('tenders','amountCents')} OR
  EXISTS(SELECT 1 FROM json_each(r.value,'$.lines') line GROUP BY ${j('id','line')} HAVING count(*)>1) OR
  EXISTS(SELECT 1 FROM json_each(r.value,'$.lines') line WHERE
   ${type('quantityMilli','line')} IS NOT 'integer' OR ${j('quantityMilli','line')}<=0 OR
   (${j('stock','line')} IS NOT NULL AND NOT ${ref('stockLot',j('stock.lotId','line'),`AND ${j('itemId','target')}=${j('stock.itemId','line')}
    AND ${j('binId','target')}=${j('binId')} AND ${j('reference','target')}=${j('stock.reference','line')}
    AND ${j('serial','target')}=${j('stock.serial','line')} AND ${j('supplierLot','target')}=${j('stock.supplierLot','line')}
    AND (${j('serial','target')}='' OR ${j('quantityMilli','line')}=1000)`)}) OR
   1<>(SELECT count(*) FROM ${records} m WHERE m.kind='stockMovement' AND ${j('source.kind','m')}='counterReceipt' AND ${j('source.id','m')}=r.id
    AND ${j('itemId','m')}=COALESCE(${j('stock.itemId','line')},${j('id','line')}) AND ${j('source.lotId','m')} IS ${j('stock.lotId','line')} AND ${j('binId','m')}=${j('binId')} AND
    ${j('deltaMilli','m')}=CASE WHEN ${j('kind')}='sale' THEN -${j('quantityMilli','line')} ELSE ${j('quantityMilli','line')} END)) OR
  EXISTS(SELECT 1 FROM json_each(r.value,'$.tenders') tender WHERE
   NOT ${validCents('amountCents','tender')} OR ${j('amountCents','tender')}<=0 OR NOT ${text('label','tender')} OR
   ${j('method','tender')} IS NULL OR ${j('method','tender')} NOT IN ('cash','check','other','customer-credit') OR
   (${j('method','tender')}='other' AND NOT ${ref('counterTender',j('tenderId','tender'))}) OR
   (${j('method','tender')}='check' AND (NOT ${text('check.number','tender')} OR NOT ${text('check.payer','tender')} OR NOT ${text('check.bank','tender')} OR julianday(${j('check.on','tender')}) IS NULL)) OR
   (${j('method','tender')}='customer-credit' AND NOT EXISTS(SELECT 1 FROM ${records} credit WHERE credit.kind IN ('deposit','creditNote') AND credit.kind=${j('credit.kind','tender')} AND credit.id=${j('credit.sourceId','tender')})))`)
 await rejectIf('counter_duplicate_receipt',`SELECT 1 FROM ${records} r WHERE kind='counterReceipt' GROUP BY ${j('reference')} HAVING count(*)>1`)
 await rejectIf('counter_duplicate_number',`SELECT 1 FROM ${records} r WHERE kind='counterReceipt' GROUP BY ${j('number')} HAVING count(*)>1`)
 await rejectIf('counter_return_quantity',`WITH returned AS (
  SELECT ${j('saleId')} AS saleId,${j('id','line')} AS lineId,${j('stock.lotId','line')} AS lotId,sum(${j('quantityMilli','line')}) AS quantity
  FROM ${records} r,json_each(r.value,'$.lines') line WHERE r.kind='counterReceipt' AND ${j('kind')}='return' GROUP BY 1,2,3
 ) SELECT 1 FROM returned p JOIN ${records} sale ON sale.kind='counterReceipt' AND sale.id=p.saleId
 WHERE NOT EXISTS(SELECT 1 FROM json_each(sale.value,'$.lines') sold WHERE ${j('id','sold')}=p.lineId
 AND ${j('stock.lotId','sold')} IS p.lotId AND ${j('quantityMilli','sold')}>=p.quantity)`)
 await rejectIf('counter_return_tender',`WITH returned AS (
  SELECT ${j('saleId')} AS saleId,${j('saleTenderIndex','tender')} AS sourceIndex,${j('method','tender')} AS method,
   ${j('tenderId','tender')} AS tenderId,${j('credit.kind','tender')} AS creditKind,${j('credit.sourceId','tender')} AS creditId,
   sum(${j('amountCents','tender')}) AS amount
  FROM ${records} r,json_each(r.value,'$.tenders') tender WHERE r.kind='counterReceipt' AND ${j('kind')}='return' GROUP BY 1,2,3,4,5,6
 ) SELECT 1 FROM returned p JOIN ${records} sale ON sale.kind='counterReceipt' AND sale.id=p.saleId
 WHERE NOT EXISTS(SELECT 1 FROM json_each(sale.value,'$.tenders') sold WHERE sold.key=p.sourceIndex
 AND ${j('method','sold')}=p.method AND ${j('tenderId','sold')} IS p.tenderId
 AND ${j('credit.kind','sold')} IS p.creditKind AND ${j('credit.sourceId','sold')} IS p.creditId AND ${j('amountCents','sold')}>=p.amount)`)
 await rejectIf('counter_credit_balance',`WITH counter AS (
  SELECT ${j('credit.kind','tender')} AS kind,${j('credit.sourceId','tender')} AS id,
   sum(CASE WHEN ${j('kind')}='return' THEN -1 ELSE 1 END * ${j('amountCents','tender')}) AS spent
  FROM ${records} r,json_each(r.value,'$.tenders') tender WHERE r.kind='counterReceipt' AND ${j('method','tender')}='customer-credit' GROUP BY 1,2
 )
 SELECT 1 FROM counter c JOIN ${records} r ON r.kind=c.kind AND r.id=c.id
 WHERE c.spent<0 OR (c.kind='deposit' AND ${j('jobId')} IS NOT NULL)
 OR c.spent+COALESCE((SELECT sum(${j('amountCents','p')}) FROM ${records} p WHERE p.kind='payment' AND
  CASE WHEN c.kind='deposit' THEN ${j('depositId','p')} ELSE ${j('creditNoteId','p')} END=c.id),0)
  +CASE WHEN c.kind='deposit' THEN ${sum('refunds','amountCents')} ELSE 0 END
  > CASE WHEN c.kind='deposit' THEN ${j('amountCents')} ELSE ${j('totals.totalCents')} END`)
 await check('stockMovement','orphan_stock',`${j('source.kind')}='counterReceipt' AND NOT ${ref('counterReceipt',j('source.id'),`AND EXISTS(
  SELECT 1 FROM json_each(target.value,'$.lines') line WHERE ${j('itemId')}=COALESCE(${j('stock.itemId','line')},${j('id','line')})
   AND ${j('source.lotId')} IS ${j('stock.lotId','line')} AND ${j('binId')}=${j('binId','target')}
   AND ${j('deltaMilli')}=CASE WHEN ${j('kind','target')}='sale' THEN -${j('quantityMilli','line')} ELSE ${j('quantityMilli','line')} END)`)}`)
}
