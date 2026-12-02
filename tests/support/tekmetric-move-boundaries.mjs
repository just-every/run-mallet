import {tekmetricCustomers,tekmetricVehicles} from '../../src/mallet/imports/sources.ts'
import assert from 'node:assert/strict'
import {archive,restore,run} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'
import {applyPath,previewPath} from './tekmetric-move-journey.mjs'

function input(entity,content,metadata={}) {
 const raw=JSON.stringify({size:100,number:0,numberOfElements:content.length,totalElements:content.length,
  totalPages:content.length?1:0,content,...metadata})
 return {entity,shopId:46,raw}
}

export async function tekmetricBoundaries(t) {
 await run(async h=>{
  await shopSetup(h)
  const apply=async page=>{
   const {fingerprint}=await h.api(previewPath,page)
   return h.api(applyPath,{...page,fingerprint})
  }
  const order={id:101,shopId:46,vehicleId:201,customerId:301,repairOrderStatusId:5,repairOrderNumber:1001,
   postedDate:'2026-11-01T01:10:00-05:00',totalSales:101,amountPaid:0}
  const customer={id:301,shopId:46,firstName:'Rae',lastName:'Kim',email:'rae@example.test'}
  await t.test('sales keep their denomination and integer cents',async()=>{
   const rows=[{...order,currency:'USD'},{...order,id:102,currency:'CAD'},{...order,id:103,totalSales:0.125}]
   const receipt=await apply(input('repair-orders',rows))
   assert.deepEqual(receipt.carriedIds,[101])
   assert.deepEqual(receipt.notCarried.map(row=>row.id),[102,103])
   assert.equal(receipt.totals.totalSales,101)
   assert.deepEqual((await h.api('/api/mallet/repair-history')).orders.map(row=>row.totals.totalSales),[101])
  })
  await t.test('an unmatched payer is reported when only the original retains the customer ID',async()=>{
   const page=input('repair-orders',[{...order,id:150,repairOrderNumber:150}])
   const receipt=await apply(page)
   assert.equal(receipt.unmatched,1)
   assert.ok(receipt.notes.some(n=>n.id===150&&n.fields?.includes('customerId')))
   const original=await h.request('/api/mallet/imports/tekmetric-original?digest='+receipt.sourceDigest)
   assert.equal(await original.text(),page.raw)
  })
  await t.test('source identity and conflicting cents survive JSON number rounding',async()=>{
   const page=input('repair-orders',[order,order])
   page.raw=page.raw.replace('"totalSales":101','"totalSales":101.00000000000000001')
   const preview=await h.api(previewPath,page)
   assert.deepEqual(preview.notCarried.map(row=>row.reason),['conflicting_source_id','conflicting_source_id'])
   const people=input('customers',[customer])
   people.raw=people.raw.replace('"id":301','"id":301.00000000000000001')
   assert.equal((await h.request(previewPath,{method:'POST',body:people})).status,400)
  })
  await t.test('page totals must be possible for the supplied page size and number',async()=>{
   const empty=await h.api(previewPath,input('customers',[],{size:0,totalPages:1,first:true,last:true,empty:true}))
   assert.deepEqual(empty.counts,{in:0,carried:0,notCarried:0})
   for(const metadata of [{totalElements:101},{totalPages:2},{first:false},{last:false},{empty:true}]){
    const response=await h.request(previewPath,{method:'POST',body:input('customers',[customer],metadata)})
    assert.equal(response.status,400,JSON.stringify(metadata))
   }
  })
  await t.test('register and roster records carry their source shop identity',async()=>{
   for(const entity of ['employees','customers','vehicles']){
    const {shopId,...unscoped}=customer
    const response=await h.request(previewPath,{method:'POST',body:input(entity,[unscoped])})
    assert.equal(response.status,400,entity)
   }
  })
  await t.test('ambiguous employee mailboxes never select an account by row order',async()=>{
   const staff={...customer,id:1,deletedDate:null}
   const second={...staff,id:2,email:staff.email.toUpperCase(),deletedDate:'2026-01-01T00:00:00Z'}
   const page={...input('employees',[staff,second]),roles:{1:'admin',2:'member'}}
   const receipt=await apply(page)
   assert.deepEqual(receipt.carriedIds,[])
   assert.deepEqual(receipt.notCarried.map(x=>x.id),[1,2])
   const db=await h.mf.getD1Database('DB')
   assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM oa_operators WHERE email=?').bind(staff.email).first('n'),0)
  })
  await t.test('receipt identifies customer phone metadata kept only in the file',async()=>{
   const page=input('customers',[{...customer,phone:[{number:'555-0100',type:'WORK',primary:true}]}])
   const receipt=await apply(page)
   assert.deepEqual(receipt.carriedIds,[301])
   assert.ok(receipt.notes.some(row=>row.id===301&&row.fields?.includes('phone')))
   assert.equal((await h.state()).records.contact.find(row=>row.email===customer.email).phone,'555-0100')
  })
  await t.test('an imported customer and its shared originals can be erased',async()=>{
   const named={...customer,id:411,firstName:'Erasure',email:'erasure@example.test'}
   const first=await apply(input('customers',[named]))
   const second=await apply(input('customers',[{...named,deletedDate:'2026-02-04T12:00:00Z'}, {...customer,id:412,firstName:'Keep'}]))
   const {id:customerId}=(await h.state()).records.customerAccount.find(row=>row.tekmetricCustomerId===411)
   const plan=await h.command('retention.preview',{customerId})
   const erased=await h.command('customer.erase',{customerId,fingerprint:plan.fingerprint,consent:true,confirm:'ERASE',
    reason:'Local rehearsal',consentEvidence:'Shop owner approval'})
   assert.equal(erased.phase,'complete')
   for(const {job} of [first,second]){
    const journal=await h.api('/api/mallet/imports/journal?id='+job.id)
    assert.equal(journal.originals.find(row=>row.kind==='artifact').original.reason,'unavailable-after-erasure')
   }
   const recaptured=input('customers',[{...named,deletedDate:'2026-02-04T12:00:00Z'},{...customer,id:413}])
   assert.equal((await h.request(previewPath,{method:'POST',body:recaptured})).status,409)
  })
  await t.test('vehicle originals follow the source customer even when their vehicle row was rejected',async()=>{
   const missing={...customer,id:501,firstName:'Limited',email:'limited@example.test'}
   await apply(input('customers',[missing,{...customer,id:502}]))
   const vehicle={id:700,shopId:46,customerId:501,year:2020,make:'Honda',model:'Fit'}
   const {job}=await apply(input('vehicles',[vehicle,{...vehicle,id:701,customerId:502,licensePlate:'REGISTERED'}]))
   const {id:customerId}=(await h.state()).records.customerAccount.find(row=>row.tekmetricCustomerId===501)
   const plan=await h.command('retention.preview',{customerId})
   const erased=await h.command('customer.erase',{customerId,fingerprint:plan.fingerprint,consent:true,confirm:'ERASE',
    reason:'Local rehearsal',consentEvidence:'Shop owner approval'})
   assert.equal(erased.phase,'complete')
   const journal=await h.api('/api/mallet/imports/journal?id='+job.id)
   assert.equal(journal.originals.find(row=>row.kind==='artifact').original.reason,'unavailable-after-erasure')
   assert.deepEqual((await h.state()).records.asset.map(row=>row.identifier),['REGISTERED'])
  })
  await t.test('a pre-review shared customer record stops personal erasure before any writes',async()=>{
   const {job}=await apply(input('customers',[{...customer,id:800,firstName:'Earlier'}]))
   const {id:customerId}=(await h.state()).records.customerAccount.find(row=>row.tekmetricCustomerId===800)
   const db=await h.mf.getD1Database('DB')
   // Keep only the old job header and indexed relationships needed by the preflight.
   const old='pre-review-register'
   await db.prepare(`INSERT INTO ik_jobs(id,destination,namespace,mapping_version,principal_id,
    fingerprint,operation_key,plan_json,state,total) SELECT ?,destination,namespace,'tekmetric-api-customers-v1',
    principal_id,fingerprint,?,'{}','completed',1 FROM ik_jobs WHERE id=?`).bind(old,old,job.id).run()
   await db.prepare(`INSERT INTO ik_d1_plan_index(job_id,ordinal,source_identity,target_identity)
    SELECT ?,0,'shared-source',target_identity FROM ik_d1_plan_index WHERE job_id=?`).bind(old,job.id).run()
   const before=(await h.state()).version
   const response=await h.request('/api/mallet/commands',{method:'POST',body:{command:'retention.preview',input:{customerId}}})
   assert.equal(response.status,409)
   assert.equal((await response.json()).error,'TEKMETRIC_LEGACY_CUSTODY')
   assert.equal((await h.state()).version,before)
  })
  await t.test('owner custody applies to the role used for a saved register job',async()=>{
   const db=await h.mf.getD1Database('DB')
   const admin=await h.person('custody-review@example.test','admin')
   for(const [kind,binding] of [['customers',tekmetricCustomers],['vehicles',tekmetricVehicles]]){
    // Metadata only. The role check must precede any attempt to load a plan or original.
    const id='policy-'+kind
    await db.prepare(`INSERT INTO ik_jobs (id,destination,namespace,mapping_version,principal_id,
     fingerprint,operation_key,plan_json,state,total) VALUES(?,?,?,?,'role:owner',?,?,'{}','queued',0)`)
     .bind(id,binding.destination,binding.namespace,binding.mappingVersion,'0'.repeat(64),id).run()
    const response=await h.request('/api/mallet/imports/journal?id='+id,{as:admin.cookie})
    assert.equal(response.status,403)
   }
  })
 })
}

export async function historyRestoreBoundaries() {
 await run(async h=>{
  await shopSetup(h)
  for(const data of [
   input('customers',[{id:30,shopId:46,firstName:'Archive'}]),
   input('vehicles',[{id:20,customerId:30,shopId:46,make:'Honda',model:'Fit',licensePlate:'ARCHIVE'}]),
  ]){
   const {fingerprint}=await h.api(previewPath,data)
   await h.api(applyPath,{...data,fingerprint})
  }
  const order={id:100,shopId:46,vehicleId:20,repairOrderStatusId:5,customerId:30,
   repairOrderNumber:50,postedDate:'2026-06-01T00:00:00Z',totalSales:12005}
  const page=input('repair-orders',[order,{...order,id:101,repairOrderNumber:51}])
  const preview=await h.api(previewPath,page)
  await h.api(applyPath,{...page,fingerprint:preview.fingerprint})
  const db=await h.mf.getD1Database('DB')
  // Back up a simulated inconsistent projection. Restore must compare it with the retained original.
  await db.prepare("UPDATE mallet_records SET value=json_set(value,'$.totals.totalSales',12050) WHERE kind='tekmetricOrder'").run()
  const backup=await archive(h)
  await run(async destination=>{
   await restore(destination,backup,{status:409})
   assert.deepEqual((await destination.api('/api/mallet/repair-history')).orders,[])
  })
  await db.prepare("UPDATE mallet_records SET value=json_set(value,'$.totals.totalSales',12005) WHERE kind='tekmetricOrder'").run()
  await db.prepare("DELETE FROM mallet_records WHERE kind='tekmetricOrder' AND id='tekmetric:46:101'").run()
  await db.prepare("UPDATE mallet_tekmetric_sources SET order_ids=json_array('tekmetric:46:100')").run()
  const incomplete=await archive(h)
  await run(async destination=>{
   await restore(destination,incomplete,{status:409})
   assert.deepEqual((await destination.api('/api/mallet/repair-history')).orders,[])
  })
  await db.prepare('DELETE FROM mallet_tekmetric_sources').run()
  const missing=await archive(h)
  await run(async destination=>{
   await restore(destination,missing,{status:409})
   assert.deepEqual((await destination.api('/api/mallet/repair-history')).orders,[])
  })
 })
}
