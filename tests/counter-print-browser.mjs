import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {chromium} from '@playwright/test'
import {BitArray,Code128Reader} from '@zxing/library'
import {archive,assetInput,booking,installation,restore} from './harness.mjs'
import {handoverInput} from './support/handover-input.mjs'
import {inventoryFixture} from './support/inventory-journey.mjs'
import {publicDoor} from './support/portable-repair.mjs'
import {readyInvoice} from './support/return-journey.mjs'

// Read a scan line from the rendered barcode through an independent Code 128 decoder.
async function readLabel(page,raster){
 const png=await page.locator('.counter-barcode').screenshot()
 const pixels=await raster.evaluate(async base64=>{
  const image=new Image()
  image.src='data:image/png;base64,'+base64
  await image.decode()
  const canvas=document.createElement('canvas')
  canvas.width=image.width;canvas.height=1
  const ctx=canvas.getContext('2d')
  ctx.drawImage(image,0,Math.floor(image.height/2),image.width,1,0,0,image.width,1)
  return [...ctx.getImageData(0,0,image.width,1).data]
 },png.toString('base64'))
 const row=new BitArray(pixels.length/4)
 for(let x=0;x<pixels.length/4;x++)if(pixels[x*4]<128)row.set(x)
 const scanned=new Code128Reader().decodeRow(0,row).getText()
 assert.equal(scanned,await page.locator('.counter-label-code').textContent())
 return scanned
}

export async function counterPrintBrowser(){
 const h=await installation({entry:'tests/dev-worker.ts',network:true,assets:true,bindings:{AUTH_LOCAL:'true',RER_DEV_KEY:randomBytes(32).toString('base64url')}})
 let browser,fresh
 try{
  const setup=await fetch(h.origin+'/setup',{method:'POST',redirect:'manual',headers:{Origin:h.origin,Cookie:h.owner,'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=yes&ratePercent=7.5&partsTaxable=yes'})
  assert.equal(setup.status,303)
  const reviewer=await publicDoor(h.origin,h.owner).person('print-reviewer@example.test','admin')
  const {job}=await readyInvoice(h,{reviewer,free:true})
  const otherAsset=await h.command('asset.create',assetInput('counter-second'))
  const other=await booking(h,{asset:otherAsset,startAt:'2026-10-20T09:00:00+10:00',endAt:'2026-10-20T10:00:00+10:00'})
  assert.equal(other.job.title,job.title,'Both repair fixtures have the same title')
  await h.command('flow.collect',await handoverInput(h,job.id,job.asset.customerName))
  const {item,scans}=await inventoryFixture(h)
  await h.command('stock.item',{sku:'OTHER-PADS',barcode:'other-pads',name:item.name,unit:'each'})
  await h.command('stock.receive',{...scans,expectedQuantity:5,quantity:5,reference:'counter-opening-stock',reason:'Opening physical stock'})
  const stock=await h.api('/api/mallet/inventory')
  const originalHandovers=(await h.state()).records.handover

  browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
  const context=await browser.newContext({viewport:{width:1440,height:1000},deviceScaleFactor:3})
  await context.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const page=await context.newPage(),raster=await context.newPage()
  const preview=page.getByRole('article',{name:'Print preview'})
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const submit=async name=>{
   const navigated=page.waitForEvent('framenavigated',frame=>frame===page.mainFrame())
   await click(name);await navigated;await page.waitForLoadState('domcontentloaded')
  }
  const fit=async width=>{
   await page.setViewportSize({width,height:1000})
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
 const paperSize=async (widthPoints,heightPoints,options={})=>{
   const pdf=(await page.pdf({preferCSSPageSize:true,...options})).toString('latin1')
   const pages=[...pdf.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)]
   assert.equal(pages.length,1,'The fixture prints on one sheet')
   assert.ok(Math.abs(Number(pages[0][1])-widthPoints)<1)
   assert.ok(Math.abs(Number(pages[0][2])-heightPoints)<1)
  }
  const print=async(name,offline=false)=>{
   await page.evaluate(offline=>{
    window.print=()=>{
     document.body.dataset.printInvoked='yes'
     if(offline)throw new Error('Fixture printer disconnected')
    }
   },offline)
   await click(name)
   assert.equal(await page.locator('body').getAttribute('data-print-invoked'),'yes')
  }
  const scan=async(code,destination)=>{
   await page.getByRole('link',{name:'Scan a Mallet label',exact:true}).click()
   const input=page.getByRole('textbox',{name:'Label barcode'})
   assert.ok(await input.evaluate(el=>el===document.activeElement))
   await input.pressSequentially(code)
   await input.press('Enter')
   await page.waitForURL(h.origin+destination)
  }

  const repairPath='/app/jobs/'+job.id
  await page.goto(h.origin+repairPath)
  await submit('Prepare repair label')
  const repairPrintUrl=page.url()
  assert.match(await page.locator('main').innerText(),/DYMO · 2⅛ × 1 in/)
  assert.deepEqual(await preview.evaluate(el=>[el.offsetWidth,el.offsetHeight]),[204,96])
  await paperSize(2.125*72,72)
  const repairCode=await readLabel(page,raster)
  await print('Print label');await submit('Confirm printed')
  await scan(repairCode,repairPath)
  await page.getByRole('link',{name:'Open print job'}).click()
  await page.getByLabel('Printer and paper size').selectOption('zebra')
  await submit('Prepare reprint')
  await fit(390)
  assert.match(await page.locator('main').innerText(),/Zebra · 2 × 1 in/)
  assert.deepEqual(await preview.evaluate(el=>[el.offsetWidth,el.offsetHeight]),[192,96])
  await paperSize(2*72,72)
  assert.match(await preview.innerText(),/REPRINT/)
  assert.equal(await readLabel(page,raster),repairCode)
  await print('Print label');await submit('Confirm printed')
  await scan(repairCode,repairPath)

  await page.goto(h.origin+'/app/inventory')
  await page.getByLabel('Part SKU').selectOption(item.id)
  await submit('Open part label')
  await page.getByLabel('Printer and paper size').selectOption('zebra')
  await submit('Prepare part label')
  const partPrintUrl=page.url(),partCode=await readLabel(page,raster)
  await fit(390)
  assert.notEqual(partCode,repairCode)
  assert.doesNotMatch(await preview.innerText(),/REPRINT/)
  await print('Print label',true)
  assert.match(await page.getByRole('alert').innerText(),/print dialog could not open/i)
  await submit('Mark print failed')
  await page.reload()
  assert.match(await page.locator('main').innerText(),/Print failed · Attempt 1/)
  await submit('Retry print')
  assert.equal(page.url(),partPrintUrl)
  assert.match(await preview.innerText(),/REPRINT/)
  assert.match(await page.locator('main').innerText(),/Pending · Attempt 2/)
  await page.getByText('Previous print attempts',{exact:true}).click()
  assert.match(await page.locator('details li').innerText(),/Zebra · 2 × 1 in · Print failed/)
  await page.emulateMedia({media:'print'})
  assert.ok(await preview.getByText('REPRINT',{exact:true}).isVisible())
  assert.equal(await page.locator('.counter-print-controls').isVisible(),false)
  await page.emulateMedia({media:null})
  assert.equal(await readLabel(page,raster),partCode)
  await print('Print label');await submit('Confirm printed')
  await scan(partCode,`/app/inventory?part=${item.id}#part-labels`)
  assert.match(await page.locator('#part-labels h3').innerText(),new RegExp(item.sku))
  assert.deepEqual(await h.api('/api/mallet/inventory'),stock,'A failed print and reprint append no receipt or stock movement')

  await page.goto(h.origin+repairPath+'/return')
  const normalReceipt=await page.locator('#handover-receipt').innerText()
  await submit('Prepare Star receipt')
  assert.match(await page.locator('main').innerText(),/Star · 80 mm roll \(72 mm printable\)/)
  assert.equal(await preview.evaluate(el=>el.offsetWidth),Math.round(72*96/25.4))
  assert.equal(await preview.locator('#handover-receipt').innerText(),normalReceipt)
  assert.match(normalReceipt,/Vehicle key: 1 of 1 returned/)
  await paperSize(80*72/25.4,300*72/25.4,{width:'80mm',height:'300mm'})
  await print('Print receipt');await submit('Confirm printed')
  assert.deepEqual((await h.state()).records.handover,originalHandovers)

  const anonymous=await h.request(new URL(repairPrintUrl).pathname,{as:''})
  assert.equal(anonymous.status,303)
  const tech=await publicDoor(h.origin,h.owner).person('print-technician@example.test','member')
  assert.equal((await h.request('/app/scan-label?code='+partCode,{as:tech.cookie})).status,403)
  assert.equal((await h.request(new URL(partPrintUrl).pathname,{as:tech.cookie})).status,403)
  await h.command('counterPrint.start',{subject:'handover',subjectId:originalHandovers[0].id,format:'zebra'},{status:400})
  const jobs=(await h.state()).records.counterPrint
  const partPrint=jobs.find(j=>j.subjectId===item.id)
  assert.deepEqual(partPrint.previousAttempts,[{format:'zebra',status:'failed'}])
  assert.deepEqual(jobs.find(j=>j.subjectId===job.id).previousAttempts,[{format:'dymo',status:'printed'}])
  const agent=await h.command('agent.create',{label:'Print boundary fixture'})
  const bearer={as:'',headers:{authorization:'Bearer '+agent.token}}
  assert.equal((await h.state(bearer)).records.counterPrint,undefined)
  await h.command('counterPrint.outcome',{printId:partPrint.id,version:partPrint.version,status:'printed'},{...bearer,status:403})
  await h.command('counterPrint.outcome',{printId:partPrint.id,version:1,status:'printed'},{status:409})
  assert.deepEqual((await h.state()).records.counterPrint,jobs)

  fresh=await installation({bindings:{OWNER_EMAIL:'fresh-print-owner@example.test'}})
  const freshSetup=await fresh.mf.dispatchFetch(fresh.origin+'/setup',{method:'POST',redirect:'manual',headers:{Origin:fresh.origin,Cookie:fresh.owner,'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=yes'})
  assert.equal(freshSetup.status,303)
  assert.equal((await fresh.request('/app/scan-label?code='+partCode)).status,404,'Another company cannot resolve the label')
  await restore(fresh,await archive(h))
  assert.deepEqual((await fresh.state()).records.counterPrint,jobs)
  const recovered=await fresh.request('/app/scan-label?code='+partCode)
  assert.equal(recovered.headers.get('location'),`/app/inventory?part=${item.id}#part-labels`)
 }finally{await browser?.close();await fresh?.close();await h.close()}
}
