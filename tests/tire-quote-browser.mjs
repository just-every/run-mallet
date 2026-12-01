import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {chromium, expect} from '@playwright/test'
import {booking, installation} from './harness.mjs'

export async function tireQuoteBrowser() {
 const h=await installation({entry:'tests/dev-worker.ts',network:true,assets:true,bindings:{AUTH_LOCAL:'true',RER_DEV_KEY:randomBytes(32).toString('base64url')}})
 let browser
 try {
  const setup=await fetch(h.origin+'/setup',{method:'POST',redirect:'manual',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes&ratePercent=7.5&partsTaxable=yes'})
  assert.equal(setup.status,303)
  const asset=await h.command('asset.create',{customerName:'Cedar Fleet',label:'2019 Honda Civic',identifier:'CIVIC-19',assetType:'vehicle'})
  const {job}=await booking(h,{asset})
  const bin=await h.command('stock.bin',{code:'Tire rack',barcode:'TIRE-RACK'})
  const receive=async(sku,name)=>{
   const item=await h.command('stock.item',{sku,name,unit:'each',barcode:sku})
   await h.command('stock.receive',{itemBarcode:sku,binBarcode:bin.barcode,expectedQuantity:4,quantity:4,reference:'Receipt '+sku,reason:'Counted four at receiving'})
   return item
  }
  const good=await receive('TIRE-XL','Touring tire')
  const low=await receive('TIRE-U','Economy tire')
  await h.command('stock.catalog',{itemId:low.id,version:low.version,name:low.name,costCents:6500,sellCents:10000,tireFitment:{size:'225/45R17',loadIndex:95,speedRating:'U'}})

  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'en-US'})
  await context.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const p=await context.newPage(),errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  const submit=async(button,status)=>{
   const response=p.waitForResponse(r=>new URL(r.url()).pathname==='/app/actions'&&r.request().method()==='POST')
   await button.click()
   assert.equal((await response).status(),status)
  }
  await p.goto(h.origin+'/app/inventory/trace')
  const catalog=p.locator('section.card').filter({has:p.getByRole('heading',{name:'TIRE-XL · Touring tire',exact:true})})
  await catalog.getByText('Maintain catalog details',{exact:true}).click()
  for(const [label,value] of [['Tire size','225/45r17'],['Tire load index','94'],['Tire speed rating','v'],['Unit cost (USD)','80'],['Selling price (USD)','125']]) {
   await catalog.getByLabel(label,{exact:true}).fill(value)
  }
  await submit(catalog.getByRole('button',{name:'Save catalog details'}),303)
  await expect(catalog).toContainText('Tire fitment: 225/45R17 94V')

  const openQuote=async(sku)=>{
   await p.goto(h.origin+'/app/jobs/'+job.id)
   await p.getByText('Quote tires from shop stock',{exact:true}).click()
   const form=p.locator('form').filter({has:p.getByRole('button',{name:'Save tire quote'})})
   for(const [label,value] of [['Placard tire size','225/45R17'],['Minimum load index','92'],['Minimum speed rating','H'],['Installation per tire (USD)','24.50'],['Disposal per tire (USD)','4.25']]) {
    await form.getByLabel(label,{exact:true}).fill(value)
   }
   const item=(await h.state()).records.stockItem.find(i=>i.sku===sku)
   await form.locator('select[name="tireStockSource"]').selectOption(JSON.stringify({itemId:item.id,itemVersion:item.version}))
   await form.locator('select[name="tireDisposalTaxable"]').selectOption('yes')
   await expect(form.getByLabel('Tire count',{exact:true})).toHaveValue('4')
   return form.getByRole('button',{name:'Save tire quote'})
  }
  const before=await h.state()
  await submit(await openQuote(low.sku),409)
  await expect(p.getByRole('alert')).toContainText('meets both minimum load and speed ratings')
  assert.deepEqual((await h.state()).records.estimate,before.records.estimate)

  await submit(await openQuote(good.sku),303)
  const panel=p.locator('section.card').filter({has:p.getByRole('heading',{name:'Estimate & customer authorization',exact:true})})
  await expect(panel).toContainText('Vehicle placard: 225/45R17 · Minimum load index 92 · Minimum speed rating H')
  for(const [description,price] of [['TIRE-XL · Touring tire · 225/45R17 94V','$125.00'],['Mount and balance tires','$24.50'],['Tire disposal','$4.25']]) {
   const row=panel.getByRole('row').filter({hasText:description})
   await expect(row.getByRole('cell',{name:'4',exact:true})).toBeVisible()
   await expect(row).toContainText(price)
  }
  for(const amount of ['$615.00','$38.78','$653.78'])await expect(panel).toContainText(amount)
  const saved=(await h.state()).records.estimate[0]
  const rev=saved.revisions[0]
  assert.deepEqual(rev.tireQuote,{itemId:good.id,itemVersion:2,sku:good.sku,tire:{size:'225/45R17',loadIndex:94,speedRating:'V'},placard:{size:'225/45R17',loadIndex:92,speedRating:'H'}})
  assert.deepEqual(rev.lines.map(l=>[l.kind,l.quantity,l.unitCents,l.salesTaxCents]),[['part',4,12500,3750],['labor',4,2450,0],['fee',4,425,128]])
  assert.deepEqual(rev.totals,{currency:'USD',subtotalCents:61500,salesTaxCents:3878,totalCents:65378})
  await p.goto(h.origin+'/app/estimates/'+saved.id+'/print')
  await expect(p.locator('main')).toContainText('4 × $125.00')
  await expect(p.locator('main')).toContainText('$653.78')
  assert.deepEqual(errors,[])
 } finally {
  await browser?.close()
  await h.close()
 }
}
