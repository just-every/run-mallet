import assert from 'node:assert/strict'
import {chromium, expect} from '@playwright/test'
import {booking, installation} from './harness.mjs'
import {grantInput} from './support/governance-journey.mjs'

export async function tireQuoteBrowser() {
 const h=await installation({network:true,secureNetwork:true,assets:true})
 let browser
 try {
  const asset=await h.command('asset.create',{customerName:'Cedar Fleet',label:'2019 Honda Civic',identifier:'CIVIC-19',assetType:'vehicle'})
  const {job}=await booking(h,{asset})
  const bin=await h.command('stock.bin',{code:'Tire rack',barcode:'TIRE-RACK'})
  const remote=await h.command('stock.bin',{code:'Other shop tire rack',barcode:'OTHER-RACK'})
  await h.command('stock.location',{binId:remote.id,version:remote.version,location:'Another shop'})
  const receiveInto=(sku,bin)=>h.command('stock.receive',{itemBarcode:sku,binBarcode:bin.barcode,expectedQuantity:4,quantity:4,reference:`${bin.code} receipt ${sku}`,reason:'Counted four at receiving'})
  const receive=async(sku,name)=>{
   const item=await h.command('stock.item',{sku,name,unit:'each',barcode:sku})
   await receiveInto(sku,bin)
   return item
  }
  const good=await receive('TIRE-XL','Touring tire')
  await receiveInto(good.sku,remote)
  const low=await receive('TIRE-U','Economy tire')
  await h.command('stock.catalog',{itemId:low.id,version:low.version,name:low.name,costCents:6500,sellCents:10000,tireFitment:{size:'225/45R17',loadIndex:95,speedRating:'U'}})
  const advisor=await h.person('tire-advisor@example.test')
  await h.command('staff.grant',grantInput(advisor.id,'advisor'))

  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:1000},locale:'en-US'})
  const signIn=async(cookie)=>{
   await context.clearCookies()
   await context.addCookies(cookie.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  }
  const p=await context.newPage(),errors=[]
  p.setDefaultTimeout(8000)
  p.on('pageerror',e=>errors.push(e.message))
  const submit=async(button,status)=>{
   const response=p.waitForResponse(r=>new URL(r.url()).pathname==='/app/actions'&&r.request().method()==='POST')
   await button.click()
   assert.equal((await response).status(),status)
  }
  await signIn(h.owner)
  await p.goto(h.origin+'/setup')
  await p.getByLabel('Sales tax rate (%)',{exact:true}).fill('7.5')
  await p.getByLabel('I confirm this owner account is ready to use.').check()
  await p.getByRole('button',{name:'Finish setup',exact:true}).click()
  await p.waitForURL('**/app')
  await p.goto(h.origin+'/app/inventory/trace')
  const catalog=p.locator('section.card').filter({has:p.getByRole('heading',{name:'TIRE-XL · Touring tire',exact:true})})
  await catalog.getByText('Maintain catalog details',{exact:true}).click()
  for(const [label,value] of [['Tire size','225/45r17'],['Tire load index','94'],['Tire speed rating','v'],['Unit cost (USD)','80'],['Selling price (USD)','125']]) {
   await catalog.getByLabel(label,{exact:true}).fill(value)
  }
  await submit(catalog.getByRole('button',{name:'Save catalog details'}),303)
  await expect(catalog).toContainText('Tire fitment: 225/45R17 94V')

  await signIn(advisor.cookie)
  const openQuote=async(sku)=>{
   await p.goto(h.origin+'/app/staff')
   const form=p.locator('form').filter({has:p.getByRole('button',{name:'Save tire quote',exact:true})})
   await form.locator('select[name="staffJob"]').selectOption(JSON.stringify({jobId:job.id,version:job.version}))
   const item=(await h.state()).records.stockItem.find(i=>i.sku===sku)
   await form.locator('select[name="tireStockSource"]').selectOption(JSON.stringify({itemId:item.id,itemVersion:item.version}))
   for(const [label,value] of [['Placard tire size','225/45R17'],['Minimum load index','92'],['Minimum speed rating','H'],['Installation per tire (USD)','24.50'],['Disposal per tire (USD)','4.25']]) {
    await form.getByLabel(label,{exact:true}).fill(value)
   }
   await form.locator('select[name="tireDisposalTaxable"]').selectOption('yes')
   await expect(form.getByLabel('Tire count',{exact:true})).toHaveValue('4')
   return form
  }
  const before=await h.state()
  const lowForm=await openQuote(low.sku)
  await p.setViewportSize({width:390,height:1000})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Advisor tire quote fits a narrow viewport')
  await submit(lowForm.getByRole('button',{name:'Save tire quote'}),409)
  await expect(p.getByRole('alert')).toContainText('speed rating is below the vehicle placard minimum')
  await expect(p.getByRole('link',{name:'Return to the tire quote form'})).toHaveAttribute('href','/app/staff')
  assert.deepEqual((await h.state()).records,before.records)

  const reservation=await h.command('stock.reserve',{jobId:job.id,itemBarcode:good.barcode,binBarcode:bin.barcode,quantity:1,reference:'Tire reservation'})
  const shortForm=await openQuote(good.sku)
  await expect(shortForm.locator('select[name="tireStockSource"] option:checked')).toContainText('3 available')
  await submit(shortForm.getByRole('button',{name:'Save tire quote'}),409)
  await expect(p.getByRole('alert')).toContainText('enough unreserved tires of this SKU in the repair’s shop')
  assert.deepEqual((await h.state()).records.estimate,before.records.estimate)
  await h.command('stock.release',{reservationId:reservation.id,version:reservation.version,reason:'Returned to available stock'})

  const goodForm=await openQuote(good.sku)
  for(const [label,value,message] of [['Minimum load index','95','load index is below the vehicle placard minimum'],['Placard tire size','225/50R17','does not match the vehicle placard size']]) {
   await goodForm.getByLabel(label,{exact:true}).fill(value)
   await submit(goodForm.getByRole('button',{name:'Save tire quote'}),409)
   await expect(p.getByRole('alert')).toContainText(message)
   await openQuote(good.sku)
  }
  const stockBefore=(await h.state()).records
  await submit(goodForm.getByRole('button',{name:'Save tire quote'}),303)
  await expect(p.getByRole('heading',{name:'Estimate handoff',exact:true})).toBeVisible()
  await expect(p.locator('main')).toContainText('TIRE-XL · Touring tire · 225/45R17 94V')
  await expect(p.locator('main')).toContainText('$653.78')

  await signIn(h.owner)
  await p.setViewportSize({width:1440,height:1000})
  await p.goto(h.origin+'/app/jobs/'+job.id)
  const panel=p.locator('section.card').filter({has:p.getByRole('heading',{name:'Estimate & customer authorization',exact:true})})
  await expect(panel).toContainText('Vehicle placard: 225/45R17 · Minimum load index 92 · Minimum speed rating H')
  for(const [description,price] of [['TIRE-XL · Touring tire · 225/45R17 94V','$125.00'],['Mount and balance tires','$24.50'],['Tire disposal','$4.25']]) {
   const row=panel.getByRole('row').filter({hasText:description})
   await expect(row.getByRole('cell',{name:'4',exact:true})).toBeVisible()
   await expect(row).toContainText(price)
  }
  for(const amount of ['$615.00','$38.78','$653.78'])await expect(panel).toContainText(amount)
  const persisted=(await h.state()).records,saved=persisted.estimate[0]
  for(const kind of ['stockMovement','stockReservation'])assert.deepEqual(persisted[kind],stockBefore[kind])
  const rev=saved.revisions[0]
  assert.equal(rev.preparedBy.staffRole,'advisor')
  assert.deepEqual(rev.tireQuote,{itemId:good.id,itemVersion:2,sku:good.sku,tire:{size:'225/45R17',loadIndex:94,speedRating:'V'},placard:{size:'225/45R17',loadIndex:92,speedRating:'H'}})
  assert.deepEqual(rev.lines.map(l=>[l.kind,l.quantity,l.unitCents,l.salesTaxCents]),[['part',4,12500,3750],['labor',4,2450,0],['fee',4,425,128]])
  assert.deepEqual(rev.totals,{currency:'USD',subtotalCents:61500,salesTaxCents:3878,totalCents:65378})
  await p.goto(h.origin+'/app/estimates/'+saved.id+'/print')
  await expect(p.locator('main')).toContainText('4 × $125.00')
  await expect(p.locator('main')).toContainText('$653.78')

  await h.command('stock.catalog',{itemId:good.id,version:2,name:good.name,costCents:8000,sellCents:13000})
  await p.goto(h.origin+'/app/jobs/'+job.id)
  await expect(panel).toContainText('$653.78')
  await p.getByText('Revise tire quote',{exact:true}).click()
  const revise=p.locator('form').filter({has:p.getByRole('button',{name:'Save tire quote',exact:true})})
  await expect(revise.getByLabel('Minimum load index',{exact:true})).toHaveValue('92')
  await expect(revise.locator('select[name="tireStockSource"] option:checked')).toContainText('$130.00 each')
  await submit(revise.getByRole('button',{name:'Save tire quote'}),303)
  await expect(panel).toContainText('$675.28')
  const revised=(await h.state()).records.estimate[0]
  assert.deepEqual(revised.revisions[0],rev)
  assert.deepEqual(revised.revisions[1].tireQuote,{...rev.tireQuote,itemVersion:3})
  assert.deepEqual(errors,[])
 } finally {
  await browser?.close()
  await h.close()
 }
}
