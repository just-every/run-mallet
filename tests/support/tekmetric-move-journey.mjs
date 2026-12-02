import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import {performance} from 'node:perf_hooks'

const directory=new URL('../fixtures/tekmetric/northline/',import.meta.url)
export const previewPath='/api/mallet/imports/tekmetric-page-preview'
export const applyPath='/api/mallet/imports/tekmetric-page-apply'
const roles=Object.fromEntries(Array.from({length:10},(_,i)=>[3001+i,i===0?'owner':i===1?'admin':'member']))
const entities=['employees','customers','vehicles','repair-orders','appointments','jobs']

export async function northlinePages(){
 const names=(await readdir(directory)).filter(name=>name.endsWith('.json')).sort()
 return Promise.all(entities.flatMap(entity=>names.filter(name=>name.startsWith(entity+'-')).map(async name=>{
  const raw=await readFile(new URL(name,directory),'utf8')
  return {entity,shopId:46,raw,...(entity==='employees'?{roles}:{})}
 })))
}

export async function moveNorthline(api,pages,review=()=>{}){
 const start=performance.now(),counts={},reasons={},receipts=[]
 const ids=new Map()
 for(const input of pages){
  const preview=await api(previewPath,input)
  assert.equal(preview.counts.in,JSON.parse(input.raw).content.length)
  assert.equal(preview.counts.in,preview.counts.carried+preview.counts.notCarried)
  await review(input,preview)
  let receipt
  for(let n=0;n<12;n++){
   receipt=await api(applyPath,{...input,fingerprint:preview.fingerprint})
   assert.equal(receipt.counts.in,receipt.counts.carried+receipt.counts.notCarried+(receipt.counts.pending??0))
   if(!receipt.job||receipt.job.state==='completed')break
   assert.ok(receipt.counts.pending>0)
  }
  if(receipt.job)assert.equal(receipt.job.state,'completed')
  assert.deepEqual(receipt.notCarried,preview.notCarried)
  assert.deepEqual(receipt.notes,preview.notes)
  const total=counts[input.entity]??={in:0,carried:0,notCarried:0}
  const imported=ids.get(input.entity)??new Set()
  ids.set(input.entity,imported)
  for(const rowId of receipt.carriedIds??[]){
   assert.ok(!imported.has(rowId),'Rehearsal counts every carried identity only once')
   imported.add(rowId)
  }
  total.in+=receipt.counts.in
  total.carried=imported.size
  total.notCarried+=receipt.counts.notCarried
  for(const issue of receipt.notCarried)reasons[issue.reason]=(reasons[issue.reason]??0)+1
  receipts.push(receipt)
 }
 return {counts,reasons,receipts,ms:Math.round(performance.now()-start)}
}

export const expectedCounts={
 employees:{in:11,carried:10,notCarried:1},
 customers:{in:301,carried:299,notCarried:2},
 vehicles:{in:341,carried:337,notCarried:4},
 'repair-orders':{in:481,carried:477,notCarried:4},
 appointments:{in:32,carried:0,notCarried:32},
 jobs:{in:43,carried:0,notCarried:43},
}
