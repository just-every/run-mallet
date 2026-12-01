import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from '@playwright/test'
import {archive,installation,restore} from './harness.mjs'
import {checkInFields,checkInPost,checkInTemplate} from './support/check-in-journey.mjs'
import {shopSetup} from './support/diagnosis-journey.mjs'

export async function vinCheckInBrowser(){
 const fixture=JSON.parse(await readFile('tests/fixtures/vpic/cr-v.json','utf8'))
 const vin=fixture.Results[0].VIN,manualVin='1M8GDM9AXKP042788',lookups=[],requests=[]
 const h=await installation({network:true,secureNetwork:true,assets:true,outboundService:request=>{
  const url=new URL(request.url),identifier=url.pathname.split('/').at(-1)
  lookups.push(identifier)
  requests.push({method:request.method,url:url.href,hasCookie:request.headers.has('cookie'),hasAuthorization:request.headers.has('authorization')})
  return identifier===vin?Response.json(fixture):new Response(null,{status:503})
 }})
 let browser
 try{
  await shopSetup(h)
  await h.command('tax.configure',{ratePercent:7.5,partsTaxable:true,laborTaxable:true})
  const template=await h.command('intakeForm.publish',checkInTemplate)
  const invitation=await h.command('checkin.issue',{templateId:template.id,templateVersion:template.version})
  await checkInPost(h,invitation.url,{...checkInFields,vehicleIdentifier:vin.toLowerCase(),diagnosticTotalCents:invitation.quote.totals.totalCents})

  const registerPath='/app/check-ins/vehicle',command='checkin.registerVehicle'
  const lookupDirect=(cookie,origin=h.origin,fields={})=>h.mf.dispatchFetch(h.origin+'/app/actions',{method:'POST',redirect:'manual',headers:{cookie,origin,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({command,lookupVin:'yes',identifier:vin,...fields})})
  const member=await h.person('vin-technician@example.test')
  assert.equal((await lookupDirect('')).status,303)
  assert.equal((await lookupDirect(member.cookie)).status,403)
  assert.equal((await lookupDirect(h.owner,'https://elsewhere.test')).status,403)
  assert.equal((await lookupDirect(h.owner,h.origin,{requestId:invitation.id,identifier:manualVin})).status,409)
  await h.command(command,{identifier:vin,vinDecode:{response:fixture}},{status:404})
  assert.deepEqual(lookups,[])

  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:1000}})
  await context.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const page=await context.newPage(),errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto(h.origin+'/app/check-ins')
  await page.getByRole('link',{name:'Register vehicle by VIN',exact:true}).click()
  assert.equal(await page.getByLabel('VIN or plate').inputValue(),vin.toLowerCase())
  assert.equal(await page.getByLabel('Customer name').inputValue(),checkInFields.contactName)
  await page.getByLabel('Trim',{exact:true}).fill('EX-L')
  await page.getByRole('button',{name:'Look up VIN'}).click()
  assert.deepEqual(requests,[{method:'GET',url:`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin}?format=json`,hasCookie:false,hasAuthorization:false}])
  assert.match(await page.getByRole('status').innerText(),/Check Digit.*Verify the details/)
  assert.equal(await page.getByLabel('VIN',{exact:true}).inputValue(),vin)
  const decoded={year:'2019',make:'HONDA',model:'CR-V',engine:'1.5 L · 4 cylinders · In-Line · L15B7',trim:'EX',drivetrain:'AWD/All-Wheel Drive',fuel:'Gasoline'}
  for(const [key,value] of Object.entries({...decoded,trim:'EX-L'}))assert.equal(await page.locator(`[name="spec:${key}"]`).inputValue(),value)
  await page.getByText('NHTSA vPIC response',{exact:true}).click()
  assert.match(await page.locator('main details pre').innerText(),/"Trim": "EX"/)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.equal((await h.state()).records.asset?.length??0,0)
  await page.getByLabel('Engine',{exact:true}).fill('1.5 L turbo, verified on emissions label')
  await page.getByRole('button',{name:'Save vehicle'}).click()
  assert.equal(new URL(page.url()).pathname,'/app/check-ins')
  const state=await h.state(),[asset]=state.records.asset,[queued]=state.records.counterIntake
  const corrected={...decoded,trim:'EX-L',engine:'1.5 L turbo, verified on emissions label'}
  assert.equal(state.records.asset.length,1)
  assert.equal(asset.identifier,vin)
  assert.equal(asset.label,'2019 HONDA CR-V')
  assert.deepEqual(asset.specifications,corrected)
  assert.equal(asset.vinDecode.provider,'NHTSA vPIC')
  assert.equal(asset.vinDecode.vin,vin)
  assert.ok(Number.isFinite(Date.parse(asset.vinDecode.at)))
  assert.deepEqual(asset.vinDecode.response,fixture)
  assert.equal(queued.status,'queued')
  assert.equal(queued.jobId,null)
  assert.deepEqual(JSON.parse(await page.getByLabel('Match the verified vehicle').inputValue()),{id:asset.id,version:asset.version})
  const assetHref='/app/assets/'+asset.id
  assert.equal(await page.getByRole('link',{name:'Open existing vehicle'}).getAttribute('href'),assetHref)
  await page.getByRole('link',{name:'Open existing vehicle'}).click()
  await page.getByText('NHTSA vPIC response',{exact:true}).click()
  assert.match(await page.locator('main details pre').innerText(),/"Trim": "EX"/)
  assert.equal(await page.getByLabel('Trim',{exact:true}).inputValue(),'EX-L')

  await page.goto(h.origin+registerPath)
  await page.getByLabel('VIN or plate').fill(vin.toLowerCase())
  const duplicate=page.waitForResponse(response=>response.url().endsWith('/app/actions')&&response.request().method()==='POST')
  await page.getByRole('button',{name:'Look up VIN'}).click()
  assert.equal((await duplicate).status(),409)
  assert.equal(await page.getByRole('link',{name:'Open existing vehicle'}).getAttribute('href'),assetHref)
  assert.deepEqual((await h.state()).records.asset,[asset])
  assert.deepEqual(lookups,[vin],'Duplicate lookup does not call the provider')
  const duplicateSave=await h.command('asset.create',{identifier:vin,customerName:'Different name',label:'Other vehicle'},{status:409})
  assert.equal(duplicateSave.details.assetId,asset.id)
  const confirmed=await h.command('checkin.confirm',{
   requestId:queued.id,version:queued.version,assetId:asset.id,assetVersion:asset.version,
   contactEvidence:'Verified customer at the counter.',vehicleEvidence:'Matched the physical VIN and emissions label.',keyReceipt:'Received one key.',
   bayId:'Bay 1',technicianId:state.actor.id,startAt:'2026-10-23T09:00:00-04:00',endAt:'2026-10-23T10:00:00-04:00',
   confirmBooking:true,confirmDiagnosticSpend:true,reviewedDiagnosticTotalCents:invitation.quote.totals.totalCents
  })
  const booked=await h.state(),job=booked.records.job.find(row=>row.id===confirmed.jobId),bookedAsset=booked.records.asset[0]
  assert.equal(job.assetId,asset.id)
  assert.deepEqual(job.asset.specifications,corrected)
  await h.command('asset.update',{...bookedAsset,assetId:asset.id,specifications:{...corrected,trim:'EX-L AWD'}})
  const amended=await h.state()
  assert.deepEqual(amended.records.asset[0].vinDecode,asset.vinDecode)
  assert.deepEqual(amended.records.job[0].asset.specifications,corrected)

  await page.goto(h.origin+registerPath)
  await page.getByLabel('VIN or plate').fill(manualVin)
  await page.getByLabel('Customer name').fill('Walk-in customer')
  await page.getByRole('button',{name:'Look up VIN'}).click()
  assert.match(await page.getByRole('status').innerText(),/Enter the vehicle details manually/)
  assert.equal(await page.getByLabel('VIN or plate').inputValue(),manualVin)
  assert.equal(await page.getByLabel('Customer name').inputValue(),'Walk-in customer')
  await page.getByLabel('Make',{exact:true}).fill('MCI')
  await page.getByLabel('Model',{exact:true}).fill('Coach')
  await page.getByLabel('Model',{exact:true}).press('Enter')
  assert.match(new URL(page.url()).pathname,/^\/app\/assets\//)
  const manual=(await h.state()).records.asset.find(row=>row.identifier===manualVin)
  assert.equal(manual.label,'MCI Coach')
  assert.deepEqual(manual.specifications,{make:'MCI',model:'Coach'})
  assert.equal(manual.vinDecode,undefined)
  assert.deepEqual(lookups,[vin,manualVin])
  assert.deepEqual(errors,[])

  const backup=await archive(h),fresh=await installation({bindings:{OWNER_EMAIL:'vin-restore@example.test'}})
  try{
   const empty=await fresh.state()
   assert.equal(empty.records.asset,undefined)
   assert.equal(empty.records.counterIntake,undefined)
   await restore(fresh,backup)
   const recovered=await fresh.state()
   assert.deepEqual(recovered.records.asset,(await h.state()).records.asset)
   assert.deepEqual(recovered.records.job[0].asset.specifications,corrected)
  }finally{await fresh.close()}
 }finally{await browser?.close();await h.close()}
}
