import assert from 'node:assert/strict'
import {archive,restore,run} from '../harness.mjs'
import {signIn} from './strong-auth-journey.mjs'
import {portalSignIn} from './portal-journey.mjs'
import {shopSetup} from './diagnosis-journey.mjs'
import {applyPath,expectedCounts,moveNorthline,northlinePages,previewPath} from './tekmetric-move-journey.mjs'

const stateInventory=async h=>{
 const db=await h.mf.getD1Database('DB')
 const [records,people,sideEffects]=await db.batch([
  db.prepare("SELECT kind,count(*) AS count FROM mallet_records GROUP BY kind ORDER BY kind"),
  db.prepare("SELECT id,email,display_name,role,status,version FROM oa_operators ORDER BY email"),
  db.prepare(`SELECT (SELECT count(*) FROM oa_tokens WHERE kind='invite') AS invitations,
    (SELECT count(*) FROM mallet_portal_tokens) AS portal, (SELECT count(*) FROM mallet_jobs) AS background,
    (SELECT count(*) FROM mallet_tekmetric_sources) AS originals,(SELECT count(*) FROM ik_jobs) AS imports,
    (SELECT version FROM mallet_meta WHERE id=1) AS version`),
 ])
 return {records:Object.fromEntries(records.results.map(({kind,count})=>[kind,count])),people:people.results,sideEffects:sideEffects.results[0]}
}

export async function tekmetricMoveProof(){
 await run(async h=>{
  await shopSetup(h)
  const pages=await northlinePages(),staff=pages[0],customer=pages.find(p=>p.entity==='customers')
  const before=await stateInventory(h)
  await h.api(previewPath,staff,{as:'',status:401})
  await h.api(previewPath,staff,{headers:{origin:'https://elsewhere.example.com'},status:403})
  const staffPreview=await h.api(previewPath,staff)
  await h.api(applyPath,{...staff,fingerprint:staffPreview.fingerprint},{status:403})
  assert.deepEqual(await stateInventory(h),before,'preview and denied apply publish nothing')
  await h.stepUp()
  const ready=await stateInventory(h)
  const badPage=JSON.parse(customer.raw);badPage.numberOfElements=0
  assert.equal((await h.api(previewPath,{...customer,raw:JSON.stringify(badPage)},{status:400})).error,'TEKMETRIC_PAGINATION')
  const firstPreview=await h.api(previewPath,customer)
  assert.equal((await h.api(applyPath,{...customer,raw:customer.raw+' ',fingerprint:firstPreview.fingerprint},{status:409})).error,'TEKMETRIC_REVIEW_CHANGED')
  assert.deepEqual(await stateInventory(h),ready)

  const runPage=async(path,input)=>{
   const response=await h.request(path,{method:'POST',body:input})
   const type=response.headers.get('content-type')??''
   if(!type.includes('application/json'))assert.fail(`${input.entity} ${path} HTTP ${response.status}: ${(await response.text()).slice(0,400)}`)
   const value=await response.json()
   assert.equal(response.status,200,JSON.stringify({entity:input.entity,path,error:value.error,message:value.message}))
   return value
  }
  const started=await moveNorthline(runPage,pages)
  console.log('Tekmetric first pass',started.ms,'ms')
  assert.deepEqual(started.counts,expectedCounts)
  assert.deepEqual(started.reasons,{duplicate_source_row:4,deleted_in_source:4,vehicle_identifier_in_use:1,customer_account_missing:1,
    order_is_not_posted:2,appointment_requires_reviewed_service_and_resource_mapping:31,job_requires_exact_revision_and_work_evidence:43})
  assert.ok(started.receipts.some(r=>r.notes.some(note=>note.reason==='external_links_in_original_only'&&note.id===4001)))
  assert.equal(started.receipts.filter(r=>r.entity==='repair-orders').reduce((n,r)=>n+r.unmatched,0),0)
  const after=await stateInventory(h)
  assert.equal(after.people.length,expectedCounts.employees.carried)
  assert.equal(after.records.customerAccount,expectedCounts.customers.carried)
  assert.equal(after.records.contact,expectedCounts.customers.carried)
  assert.equal(after.records.asset,expectedCounts.vehicles.carried)
  assert.equal(after.records.tekmetricOrder,expectedCounts['repair-orders'].carried)
  for(const kind of ['job','appointment','invoice','payment','estimate','approval','outreach'])assert.equal(after.records[kind],undefined)
  assert.equal(after.sideEffects.invitations,0)
  assert.equal(after.sideEffects.portal,0)
  assert.equal(after.sideEffects.background,0)
  assert.equal(h.messages.length,0,'Nothing reached the outbound mail edge during import')
  const active=after.people.find(p=>p.id==='tm-employee-46-3003')
  assert.deepEqual([active.role,active.status,active.version],['member','active',1])
  assert.equal(after.people.find(p=>p.id==='tm-employee-46-3010').status,'inactive')
  const technician=await signIn(h,active.email)
  const requestedMessages=h.messages.length
  assert.equal((await h.api('/auth/session',undefined,{as:technician})).operator.id,active.id)
  await h.api(previewPath,staff,{as:technician,status:403})
  const beforeReplay=await stateInventory(h)
  const replay=await moveNorthline(runPage,pages)
  console.log('Tekmetric replay',replay.ms,'ms')
  assert.deepEqual(replay.counts,expectedCounts)
  assert.ok(replay.receipts.every(r=>(r.added??0)+(r.updated??0)===0))
  assert.deepEqual(await stateInventory(h),beforeReplay,'replay leaves counts, records, audit, journals and revisions unchanged')
  assert.equal(h.messages.length,requestedMessages,'Replay also never sends mail')

  console.log('Tekmetric checking owner and payer records')
  const state=await h.state(),profile=JSON.parse(customer.raw).content
  const vehiclePage=JSON.parse(pages.find(p=>p.entity==='vehicles').raw).content
  const orderInput=pages.find(p=>p.entity==='repair-orders'),sourceOrders=JSON.parse(orderInput.raw).content
  const captured=started.receipts.find(r=>r.entity==='repair-orders')
  const original=await h.request('/api/mallet/imports/tekmetric-original?digest='+captured.sourceDigest)
  assert.equal(await original.text(),orderInput.raw)
  const customerJournal=await h.api('/api/mallet/imports/journal?id='+started.receipts.find(r=>r.entity==='customers').job.id)
  assert.equal(Buffer.from(customerJournal.originals.find(row=>row.kind==='artifact').original.base64,'base64').toString(),customer.raw)
  const allOrders=pages.filter(p=>p.entity==='repair-orders').flatMap(p=>JSON.parse(p.raw).content)
  const posted=allOrders.filter((row,i,all)=>[5,6].includes(row.repairOrderStatus.id)&&all.findIndex(x=>x.id===row.id)===i)
  const sum=posted.reduce((n,row)=>n+row.totalSales,0)
  assert.equal(started.receipts.filter(r=>r.entity==='repair-orders').reduce((n,r)=>n+r.totals.totalSales,0),sum)
  await h.api('/api/mallet/portal/repairs',undefined,{as:'',status:403})

  // One fixed sample spans fleet, individual, both sides of the DST fold and a plate-only vehicle.
  for(const id of [4001,4002,4003,4004,4005]){
   const source=sourceOrders.find(row=>row.id===id)
   const vehicle=vehiclePage.find(row=>row.id===source.vehicleId)
   const customer=profile.find(row=>row.id===source.customerId)
   const asset=state.records.asset.find(row=>row.id==='tm-vehicle-46-'+vehicle.id)
   const account=state.records.customerAccount.find(row=>row.id===asset.customerAccountId)
   const contact=state.records.contact.find(row=>row.id===account.billingContactId)
   const label=[vehicle.year,vehicle.make,vehicle.model,vehicle.subModel].join(' '),identifier=vehicle.vin||vehicle.licensePlate
   assert.deepEqual([asset.label,asset.identifier,asset.createdAt,asset.specifications],
    [label,identifier,new Date(vehicle.createdDate).toISOString(),
     {year:String(vehicle.year),make:vehicle.make,model:vehicle.model,trim:vehicle.subModel,engine:vehicle.engine,drivetrain:vehicle.driveType}])
   assert.deepEqual([account.name,account.notes,contact.email,contact.phone,contact.communication,account.authorizerId],
    [[customer.firstName,customer.lastName].filter(Boolean).join(' '),customer.notes,customer.email,customer.phone[0].number,'none',null])
   const orders=(await h.api('/api/mallet/repair-history?q='+source.repairOrderNumber)).orders
   assert.equal(orders.length,1)
   assert.deepEqual([orders[0].assetId,orders[0].sourceId,orders[0].postedDate,orders[0].statusId,orders[0].totals.totalSales,orders[0].totals.amountPaid],
    [asset.id,id,source.postedDate,source.repairOrderStatus.id,source.totalSales,source.amountPaid])
   const ownerPage=await (await h.request('/app/repair-history?q='+source.repairOrderNumber)).text()
   assert.ok(ownerPage.includes('Tekmetric RO '+source.repairOrderNumber)&&ownerPage.includes(label))
   const ownerAsset=await (await h.request('/app/assets/'+asset.id)).text()
   assert.ok(ownerAsset.includes(label)&&ownerAsset.includes(identifier))
   const ownerAccount=await (await h.request('/app/accounts?q='+encodeURIComponent(customer.email))).text()
   assert.ok(ownerAccount.includes(customer.email)&&ownerAccount.includes(account.name))
   // This separate customer-initiated sign-in uses the test mail sink only.
   const payer=await portalSignIn(h,contact.email,account.name)
   const view=await h.api('/api/mallet/portal/repairs',undefined,{as:payer.cookie})
   assert.deepEqual(view.account,{id:account.id,name:account.name})
   const own=view.vehicles.find(row=>row.id===asset.id)
   assert.deepEqual([own.label,own.identifier],[label,identifier])
   assert.deepEqual(own.importedHistory.find(row=>row.number===source.repairOrderNumber),{number:source.repairOrderNumber,postedAt:source.postedDate})
   for(const vehicle of view.vehicles){
    const expected=posted.filter(row=>row.customerId===source.customerId&&vehicle.id==='tm-vehicle-46-'+row.vehicleId)
     .map(row=>({number:row.repairOrderNumber,postedAt:row.postedDate}))
     .sort((a,b)=>Date.parse(b.postedAt)-Date.parse(a.postedAt)||b.number-a.number)
    assert.deepEqual(vehicle.importedHistory,expected)
   }
   const portal=await (await h.request('/portal/repairs',{as:payer.cookie})).text()
   assert.ok(portal.includes('Tekmetric RO '+source.repairOrderNumber)&&portal.includes(label))
   assert.ok(!portal.includes(contact.email)&&!portal.includes('files.example.com')&&!portal.includes('Intermittent at low speeds.'))
  }

  console.log('Tekmetric checking backup and restore')
  const backup=await archive(h)
  await run(async destination=>{
   await restore(destination,backup)
   const restored=await stateInventory(destination)
   const originals=await h.mf.getD1Database('DB'),copy=await destination.mf.getD1Database('DB')
   for(const kind of ['customerAccount','contact','asset','tekmetricOrder']){
    assert.equal(restored.records[kind],after.records[kind])
    const query='SELECT id,revision,value FROM mallet_records WHERE kind=? ORDER BY id'
    assert.deepEqual((await copy.prepare(query).bind(kind).all()).results,(await originals.prepare(query).bind(kind).all()).results)
   }
   assert.equal(restored.people.length,1,'Workshop backups do not carry operator authority')
   assert.equal((await destination.api('/api/mallet/repair-history?q=6100')).orders[0].sourceId,4001)
  })
  const {id:customerId}=state.records.customerAccount.find(row=>row.tekmetricCustomerId===sourceOrders[0].customerId)
  const erasePlan=await h.command('retention.preview',{customerId})
  const erased=await h.command('customer.erase',{customerId,fingerprint:erasePlan.fingerprint,consent:true,confirm:'ERASE',
   reason:'Rehearsal after backup verification',consentEvidence:'Synthetic owner approval'})
  assert.equal(erased.phase,'complete')
  assert.equal((await h.request('/api/mallet/imports/tekmetric-original?digest='+captured.sourceDigest)).status,404)
  console.log(JSON.stringify({counts:started.counts,reasons:started.reasons,applyMs:started.ms,replayMs:replay.ms,spotOrders:[4001,4002,4003,4004,4005],sumCents:sum}))
 },{bindings:{OWNER_EMAIL:'owner@example.com'}})
}
