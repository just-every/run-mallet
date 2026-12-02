import { createHash } from 'node:crypto'
import { sourceOrderFacts, tekmetricSource } from '../imports/tekmetric-source.ts'
import { tekmetricPage } from '../imports/tekmetric-page.ts'
import { refuse } from './validate-staged.mjs'

export async function validateTekmetricSources({db,table,rejectIf,index}) {
 const sources=table('mallet_tekmetric_sources'),records=table('mallet_records')
 // Legacy history predates original-file custody. API page history always has a source receipt,
 // even after erasure withdraws its bytes.
 if(records)await rejectIf('tekmetric_source_missing',`SELECT 1 FROM ${records} o WHERE o.kind='tekmetricOrder'
  AND (json_extract(o.value,'$.apiPage')=1 OR json_extract(o.value,'$.customerId') IS NOT NULL)
  ${sources?`AND NOT EXISTS(SELECT 1 FROM ${sources} s WHERE s.digest=json_extract(o.value,'$.sourceDigest'))`:''}`)
 if(!sources)return
 if(!records)refuse('tekmetric_records_missing')
 await index('mallet_tekmetric_sources','digest','digest',true)
 await rejectIf('tekmetric_source_shape',`SELECT 1 FROM ${sources} WHERE
   typeof(digest)<>'text' OR length(digest)<>64 OR digest GLOB '*[^0-9a-f]*'
   OR NOT json_valid(order_ids) OR (original IS NULL)<>(withdrawn_at IS NOT NULL)
   OR (withdrawn_at IS NOT NULL AND julianday(withdrawn_at) IS NULL)
   OR (original IS NOT NULL AND (typeof(original)<>'text' OR length(CAST(original AS BLOB)) NOT BETWEEN 1 AND 131072))`)
 await rejectIf('tekmetric_source_links',`SELECT 1 FROM ${sources} s WHERE
   json_type(s.order_ids)<>'array' OR json_array_length(s.order_ids) NOT BETWEEN 1 AND 100
   OR EXISTS(SELECT 1 FROM json_each(s.order_ids) j WHERE j.type<>'text'
     OR NOT EXISTS(SELECT 1 FROM ${records} o WHERE o.kind='tekmetricOrder' AND o.id=j.value))
   OR (SELECT count(DISTINCT value) FROM json_each(s.order_ids))<>json_array_length(s.order_ids)`)
 await rejectIf('tekmetric_source_links',`SELECT 1 FROM ${records} o JOIN ${sources} s
  ON s.digest=json_extract(o.value,'$.sourceDigest') WHERE o.kind='tekmetricOrder'
  AND NOT EXISTS(SELECT 1 FROM json_each(s.order_ids) WHERE value=o.id)`)
 let cursor=''
 for(;;){
  const batch=await db.prepare(`SELECT digest,order_ids,original FROM ${sources}
    WHERE digest>? AND withdrawn_at IS NULL ORDER BY digest LIMIT 10`).bind(cursor).all()
  if(!batch.results.length)return
  for(const {digest,order_ids,original} of batch.results){
   if(createHash('sha256').update(original).digest('hex')!==digest)refuse('tekmetric_source_digest')
   let capture
   try{capture=JSON.parse(original.replace(/^\uFEFF/,''))}catch{refuse('tekmetric_source_json')}
   if(!Array.isArray(capture?.content))refuse('tekmetric_source_json')
   const stored=await db.prepare(`SELECT value FROM ${records} WHERE kind='tekmetricOrder'
     AND id IN (SELECT value FROM json_each(?))`).bind(order_ids).all()
   const orders=stored.results.map(row=>JSON.parse(row.value))
   const ids=capture.content.map(row=>row && `tekmetric:${row.shopId}:${row.id}`)
   // Earlier imports required every row. A partial page must reproduce exactly the
   // eligible rows under the page importer, including duplicate and rounding decisions.
   let decoded
   try{
    const page=JSON.stringify(ids)===order_ids?undefined:tekmetricPage({entity:'repair-orders',shopId:orders[0].shopId,raw:original})
    decoded=tekmetricSource(original,page).orders
   }catch{refuse('tekmetric_source_json')}
   if(JSON.stringify(decoded.map(order=>order.id))!==order_ids)refuse('tekmetric_source_links')
   const facts=new Map(decoded.map(order=>[order.id,sourceOrderFacts(order)]))
   for(const order of orders){
    if(facts.get(order.id)!==sourceOrderFacts(order))refuse('tekmetric_source_facts')
    if(order.sourceDigest===digest&&order.customerId!=null&&!capture.content.some(row=>
      row?.shopId===order.shopId&&row.id===order.sourceId&&row.customerId===order.customerId))refuse('tekmetric_source_customer')
   }
   cursor=digest
  }
 }
}
