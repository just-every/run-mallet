import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from '@playwright/test'
import {authorise,booking,estimate,installation} from '../harness.mjs'
import {shopSetup} from './diagnosis-journey.mjs'

/** Two boards stay open while only the server's time moves on: a paused repair keeps its place in the bay, and each
 * later booking appears beside it when it starts and leaves when it ends. */
export async function bayReservationJourney(){
 const at=time=>`2026-10-19T${time}:00-04:00`
 const h=await installation({network:true,assets:true,secureNetwork:true,clock:at('08:00')});let browser
 try{
  await shopSetup(h)
  const visit=async(label,start,end)=>(await booking(h,{asset:await h.command('asset.create',{customerName:'Dana Brooks',customerEmail:'',label,identifier:'synthetic-'+label.replace(' ','-'),assetType:'device'}),bayId:'Bench 3',startAt:at(start),endAt:at(end)})).job
  const paused=await visit('Tablet A','08:00','09:00'),quote=await authorise(h,await estimate(h,paused))
  const job=await h.command('work.record',{jobId:paused.id,version:(await h.state()).records.job.find(x=>x.id===paused.id).version,lineId:quote.revisions[0].lines[1].id,quantity:0.5})
  await h.command('time.clockIn');await h.command('time.start',{jobId:job.id,version:job.version,category:'nonbillable'})
  await h.setClock(at('08:30'));await h.command('time.pause',{jobId:job.id})
  const next=await visit('Tablet B','09:00','10:00'),later=await visit('Tablet C','10:30','11:00')
  await h.setClock(at('08:59'))
  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  const directory=process.env.MALLET_OPS_PROOF_DIR;if(directory)await mkdir(directory,{recursive:true})
  const errors=[],boards=[],link=visit=>`/app?ro=${visit.id}#ro`
  for(const width of [1440,390]){
   const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width,height:1000},timezoneId:'America/New_York'})
   await context.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
   const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message))
   await page.goto(h.origin+'/app?ro=none')
   await page.locator('.board-filters [name=q]').fill('Unsaved search')
   await page.locator(`.bays a[href="${link(paused)}"]`).focus()
   boards.push({width,context,page})
  }
  const shows=async(time,visits)=>{
   for(const {width,page} of boards){
    const expected=visits.map(link)
    await page.waitForFunction(expected=>JSON.stringify([...document.querySelectorAll('.bays a')].map(a=>a.getAttribute('href')))===JSON.stringify(expected),expected,{timeout:15000}).catch(async()=>assert.fail(`${time} at ${width}: ${await page.locator('.bays').innerText()}`))
    assert.equal(await page.locator('.board-filters [name=q]').inputValue(),'Unsaved search')
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('href')),link(paused),'The paused repair keeps focus')
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'The bays fit '+width)
    if(directory)await page.screenshot({path:join(directory,`bay-${time.replace(':','')}-${width}.png`)})
   }
  }
  await shows('08:59',[paused])
  await h.setClock(at('09:00'));await shows('09:00',[next,paused])
  for(const {context} of boards)for(const [visit,label] of [[next,'Tablet B'],[paused,'Tablet A']]){
   const page=await context.newPage();await page.goto(h.origin+'/app?ro=none')
   await page.locator(`.bays a[href="${link(visit)}"]`).click();await page.locator('#ro h2').waitFor()
   assert.equal(await page.locator('#ro h2').textContent(),label);await page.close()
  }
  await h.setClock(at('10:00'));await shows('10:00',[paused])
  await h.setClock(at('10:30'));await shows('10:30',[later,paused])
  assert.deepEqual(errors,[],'No browser script errors')
 }finally{await browser?.close();await h.close()}
}
