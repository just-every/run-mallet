import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {archive,assetInput,restore,run,snapshots} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'

const previewPath='/api/mallet/imports/tekmetric-preview',applyPath='/api/mallet/imports/tekmetric-apply'
const history='/api/mallet/repair-history'
const originalPath=digest=>'/api/mallet/imports/tekmetric-original?digest='+digest
const fixture=()=>readFile(new URL('../fixtures/tekmetric/posted-orders.json',import.meta.url),'utf8')

async function submit(h,action,raw,fields={}){
 const data=new FormData()
 data.set('file',new File([raw],'posted-orders.json',{type:'application/json'}))
 for(const [key,value] of Object.entries(fields))data.set(key,value)
 const request=new Request(h.origin+'/app/move-in/tekmetric-'+action,{method:'POST',body:data})
 return h.mf.dispatchFetch(request.url,{
  method:'POST',body:await request.arrayBuffer(),
  headers:{cookie:h.owner,origin:h.origin,'content-type':request.headers.get('content-type')},redirect:'manual',
 })
}

export async function tekmetricHistoryJourney(h){
 await shopSetup(h)
 const raw=await fixture(),capture=JSON.parse(raw)
 const asset=await h.command('asset.create',{...assetInput(),label:'Accord LX',identifier:capture.vehicles[0].vin.toLowerCase()})
 const advisor=await h.person('advisor@example.test','admin'),technician=await h.person('tech@example.test')
 await h.api(previewPath,{raw},{as:advisor.cookie,status:403})
 await h.api(applyPath,{raw},{as:'',status:401})
 const before=await h.state(),auditBefore=await h.api('/api/mallet/audit?q=import.tekmetric.apply')
 assert.match(await (await h.request('/app/move-in')).text(),/Preview Tekmetric history/)
 const response=await submit(h,'preview',raw)
 const review=await response.text()
 assert.equal(response.status,200,review.match(/<p role="alert">([^<]*)/)?.[1])
 assert.match(review,/3 closed orders · 1 matched · 2 unmatched/)
 assert.match(review,/Accord LX/)
 assert.match(review,/VIN has no matching vehicle/)
 assert.match(review,/No VIN supplied/)
 assert.match(review,/\$678\.15/)
 assert.match(review,/one page of a multipage capture/)
 assert.match(review,/supplied on 2 of 3 orders/)
 const fingerprint=review.match(/name="fingerprint" value="([a-f0-9]{64})"/)?.[1]
 assert.ok(fingerprint)
 const result=await h.api(previewPath,{raw})
 assert.equal(result.fingerprint,fingerprint)
 assert.equal(result.sourceDigest,createHash('sha256').update(raw).digest('hex'))
 assert.deepEqual(result.totals,{totalSales:67815,taxes:3515,amountPaid:53170,laborSales:38300,partsSales:26000})
 assert.equal(result.matchedTotalSales,53170)
 assert.deepEqual(result.rows.map(row=>row.unmatched),[null,'unknown_vin','missing_vin'])
 assert.deepEqual(await h.state(),before,'preview leaves the live workshop version and records untouched')
 assert.deepEqual(await h.api('/api/mallet/audit?q=import.tekmetric.apply'),auditBefore)
 assert.deepEqual((await h.api(history)).orders,[],'preview publishes no history')
 assert.equal((await h.request(originalPath(result.sourceDigest))).status,404,'preview never stores the source file')

 const changed=raw.replace('"totalSales": 53170','"totalSales": 53171')
 const stale=await submit(h,'apply',changed,{fingerprint,confirm:'yes'})
 assert.equal(stale.status,409)
 assert.match(await stale.text(),/Preview the file again/)
 assert.equal((await submit(h,'apply',raw,{fingerprint})).status,400)
 const fresh=await h.api(previewPath,{raw:changed})
 assert.notEqual(fresh.fingerprint,fingerprint)
 assert.equal(fresh.totals.totalSales,67816)
 assert.equal((await h.api(applyPath,{raw:raw.trim(),fingerprint},{status:409})).error,'TEKMETRIC_REVIEW_CHANGED')
 assert.deepEqual((await h.api(history)).orders,[])

 const applied=await submit(h,'apply',raw,{fingerprint,confirm:'yes'})
 assert.equal(applied.status,200)
 assert.match(await applied.text(),/3 orders added/)
 const original=await h.request(originalPath(result.sourceDigest))
 assert.equal(original.status,200)
 assert.match(original.headers.get('content-disposition'),/attachment/)
 assert.equal(await original.text(),raw,'the entire source stays byte-for-byte intact')
 assert.equal((await h.request(originalPath(result.sourceDigest),{as:advisor.cookie})).status,403)
 const retained=(await h.api(history)).orders
 assert.equal(retained.length,3)
 assert.deepEqual(retained.map(row=>[row.sourceId,row.totals.totalSales,row.assetId]),[[803,2300,null],[802,12345,null],[801,53170,asset.id]])
 assert.equal(retained[2].postedDate,capture.content[0].postedDate)
 assert.deepEqual((await h.api(history+'?assetId='+asset.id)).orders,[retained[2]])
 for(const q of ['RO 4127','accord lx',capture.vehicles[0].vin.toLowerCase()]){
  assert.deepEqual((await h.api(history+'?q='+encodeURIComponent(q),undefined,{as:advisor.cookie})).orders,[retained[2]])
 }
 const vehicle=await (await h.request('/app/assets/'+asset.id)).text()
 assert.match(vehicle,new RegExp('/app/repair-history\\?assetId='+asset.id))
 assert.doesNotMatch(vehicle,/Erase unused vehicle/)
 const historyPage=await (await h.request('/app/repair-history?assetId='+asset.id)).text()
 assert.match(historyPage,/Tekmetric RO 4127 · \$531\.70/)
 assert.doesNotMatch(historyPage,/4131/)
 await h.api(history,{}, {status:405})
 await h.api(history,undefined,{as:technician.cookie,status:403})
 assert.equal((await h.state()).records.job,undefined)
 assert.equal((await h.state()).records.invoice,undefined)
 assert.equal((await h.command('asset.erase',{assetId:asset.id,confirm:'ERASE'},{status:409})).error,'ASSET_IN_USE')

 const replay=await h.api(applyPath,{raw,fingerprint})
 assert.deepEqual(replay,{fingerprint,sourceDigest:result.sourceDigest,orders:3,matched:1,unmatched:2,totals:result.totals,added:0,updated:0})
 assert.deepEqual((await h.api(history)).orders,retained)
 assert.equal((await h.api('/api/mallet/audit?q=import.tekmetric.apply')).entries.length,1)
 assert.equal((await h.api(previewPath,{raw:changed},{status:409})).error,'TEKMETRIC_ORDER_CHANGED')

 const second=await h.command('asset.create',{...assetInput(),label:'Civic',identifier:capture.vehicles[1].vin})
 assert.equal((await h.api(applyPath,{raw,fingerprint},{status:409})).error,'TEKMETRIC_REVIEW_CHANGED')
 const rematched=await h.api(previewPath,{raw})
 assert.equal(rematched.matched,2)
 const linked=await Promise.all([1,2].map(()=>h.api(applyPath,{raw,fingerprint:rematched.fingerprint})))
 assert.equal(linked.reduce((n,receipt)=>n+receipt.updated,0),1)
 assert.ok(linked.every(receipt=>receipt.added===0))
 assert.equal((await h.api(history+'?assetId='+second.id)).orders[0].totals.totalSales,12345)

 const overlapping=JSON.stringify({...capture, note:'é'.repeat(60000)})
 const overlap=await h.api(previewPath,{raw:overlapping})
 const repeat=await h.api(applyPath,{raw:overlapping,fingerprint:overlap.fingerprint})
 assert.equal(repeat.added+repeat.updated,0)
 assert.equal(await (await h.request(originalPath(overlap.sourceDigest))).text(),overlapping)
 const bareCapture='\uFEFF'+JSON.stringify({content:[{...capture.content[0],id:804,repairOrderNumber:4133}]})
 const bare=await h.api(previewPath,{raw:bareCapture})
 assert.equal(bare.unmatched,1)
 await h.api(applyPath,{raw:bareCapture,fingerprint:bare.fingerprint})
 const bareDownload=await h.request(originalPath(bare.sourceDigest))
 assert.deepEqual(Buffer.from(await bareDownload.arrayBuffer()),Buffer.from(bareCapture))
 const extraVehicleCapture='\uFEFF'+JSON.stringify({
  content:[capture.content[1]],vehicles:[{...capture.vehicles[0],vin:'\t'+capture.vehicles[0].vin.toLowerCase()+'\n',notes:'Private details on a vehicle without an order on this page'},capture.vehicles[1]],
 })
 const extra=await h.api(previewPath,{raw:extraVehicleCapture})
 await h.api(applyPath,{raw:extraVehicleCapture,fingerprint:extra.fingerprint})
 assert.deepEqual(Buffer.from(await (await h.request(originalPath(extra.sourceDigest))).arrayBuffer()),Buffer.from(extraVehicleCapture))
 const portable=await archive(h)
 await run(async destination=>{
  assert.deepEqual((await destination.api(history)).orders,[],'an independent installation has its own history')
  assert.equal((await destination.request(originalPath(result.sourceDigest))).status,404)
  await restore(destination,portable)
  assert.deepEqual((await destination.api(history)).orders,(await h.api(history)).orders)
  assert.equal(await (await destination.request(originalPath(result.sourceDigest))).text(),raw)
  assert.equal(await (await destination.request(originalPath(overlap.sourceDigest))).text(),overlapping)
  const replayed=await destination.api(applyPath,{raw,fingerprint:rematched.fingerprint})
  assert.equal(replayed.added+replayed.updated,0)
 })

 const contact=await h.command('contact.save',{name:'Synthetic customer',email:'tekmetric-customer@example.test',communication:'none'})
 const account=await h.command('customer.save',{name:'Synthetic customer',kind:'person',contactIds:[contact.id],payerId:contact.id,billingContactId:contact.id,taxStatus:'unknown'})
 await h.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:account.id,customerVersion:account.version,reason:'Customer verified the VIN'})
 const customerId=account.id
 const exported=await h.command('customer.export',{customerId})
 assert.equal(exported.records.tekmetricOrder.length,1)
 assert.ok(exported.tekmetricOriginals.some(source=>source.original===raw))
 assert.ok(exported.tekmetricOriginals.some(source=>source.original===extraVehicleCapture),'Custody also follows an extra vehicle in the exact capture')
 const categories=['personal','import'],hold=await h.command('retention.hold',{customerId,scope:'import',reason:'Preserve evidence',caseReference:'TM-1'})
 assert.equal((await h.command('retention.preview',{customerId,categories})).counts.tekmetricOriginals,0)
 await h.command('retention.release',{holdId:hold.id,version:hold.version,reason:'Hold satisfied',consent:true})
 const erasure=await h.command('retention.preview',{customerId,categories})
 assert.equal(erasure.counts.tekmetricOriginals,4,'Custody includes an order without VIN and a capture with an extra vehicle')
 const receipt=await h.command('customer.erase',{customerId,categories,fingerprint:erasure.fingerprint,reason:'Customer requested erasure',consentEvidence:'Owner verified request TM-1',consent:true,confirm:'ERASE'})
 assert.equal(receipt.counts.tekmetricOriginals,4)
 assert.equal((await h.request(originalPath(result.sourceDigest))).status,404)
 assert.equal((await h.request(originalPath(overlap.sourceDigest))).status,404)
 assert.equal((await h.request(originalPath(bare.sourceDigest))).status,404)
 assert.equal((await h.request(originalPath(extra.sourceDigest))).status,404)
 assert.equal((await h.api(previewPath,{raw:extraVehicleCapture+' '},{status:409})).error,'TEKMETRIC_SOURCE_WITHDRAWN')
 assert.equal((await h.api(previewPath,{raw:raw.trim()},{status:409})).error,'TEKMETRIC_SOURCE_WITHDRAWN')
 assert.equal((await h.api(history+'?assetId='+asset.id)).orders[0].totals.totalSales,53170)
 const afterErasure=await archive(h)
 await run(async destination=>{
  await restore(destination,afterErasure)
  assert.equal((await destination.request(originalPath(result.sourceDigest))).status,404)
  assert.equal((await destination.api(previewPath,{raw},{status:409})).error,'TEKMETRIC_SOURCE_WITHDRAWN')
 })
}

export async function tekmetricInputJourney(h){
 const original=JSON.parse(await fixture())
 const cases=[
  ['TEKMETRIC_SHOP',input=>{input.content[1].shopId=99}],
  ['TEKMETRIC_STATUS',input=>{input.content[1].repairOrderStatusId=3}],
  ['TEKMETRIC_MONEY',input=>{input.content[1].totalSales=12.345}],
  ['TEKMETRIC_DUPLICATE',input=>{input.content[1].id=input.content[0].id}],
 ]
 for(const [code,mutate] of cases){
  const input=structuredClone(original);mutate(input)
  assert.equal((await h.api(previewPath,{raw:JSON.stringify(input)},{status:400})).error,code)
 }
 const raw=await fixture()
 assert.equal((await h.api(previewPath,{raw:raw.replace('53170,','53170.00000000000000001,')},{status:400})).error,'TEKMETRIC_MONEY')
 assert.equal((await h.api(previewPath,{raw:raw.replace('"id": 801','"id": 999, "id": 801')},{status:400})).error,'TEKMETRIC_SHAPE')
 assert.equal((await h.api(previewPath,{raw:raw.replace('"id": 801','"apiKey": "synthetic-placeholder", "id": 801')},{status:400})).error,'TEKMETRIC_SOURCE')
 assert.deepEqual((await h.api(history)).orders,[])
}

export async function tekmetricUndoJourney(h){
 const raw=await fixture(),capture=JSON.parse(raw),move=await snapshots()
 move.assets.assets[0].asset_serial=capture.vehicles[0].vin
 const register=await h.api('/api/mallet/imports/preview',move)
 const job=await h.api('/api/mallet/imports/apply',{...move,fingerprint:register.fingerprint})
 const preview=await h.api(previewPath,{raw})
 const asset=preview.rows[0].order.assetId
 assert.ok(asset)
 await h.api(applyPath,{raw,fingerprint:preview.fingerprint})
 assert.equal((await h.api('/api/mallet/imports/undo',{id:job.id},{status:409})).error,'TEKMETRIC_ASSET_IN_USE')
 assert.equal((await h.api('/api/mallet/imports/journal?id='+job.id)).job.state,'completed')
 assert.equal((await h.api(history+'?assetId='+asset)).orders.length,1)
}
