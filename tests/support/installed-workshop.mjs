import assert from 'node:assert/strict'
import {chromium} from '@playwright/test'
import {publicDoor} from './portable-repair.mjs'

async function board(page, origin) {
 await page.goto(origin+'/app')
 if (new URL(page.url()).pathname === '/setup') {
  await page.locator('input[name=confirm]').check()
  await page.getByRole('button',{name:'Finish setup'}).click()
 }
 await page.waitForURL(url=>url.pathname==='/app')
 for (const width of [1440, 390]) {
  await page.setViewportSize({width,height:1000})
  await page.evaluate(()=>document.fonts.ready)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), 'Shop Board fits '+width)
 }
}

export async function workshop(ready, previous) {
 const {origin,hostname} = new URL(ready.url)
 assert.ok(hostname==='127.0.0.1'||hostname==='localhost'||hostname.endsWith('.localhost'))
 assert.ok(ready.openUrl && new URL(ready.openUrl).origin===origin)
 const browser = await chromium.launch({headless:true})
 try {
  const context = await browser.newContext()
  const page = await context.newPage()
  if (previous) {
   const stale = await page.request.get(origin+'/api/mallet/state',{headers:{cookie:previous.cookie},maxRedirects:0})
   assert.equal(stale.status(),401,'The old workshop session cannot enter the restored shop')
  }
  const entered = page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/__dev/key')
  await page.goto(ready.openUrl).catch(()=>{throw Error('Local owner navigation failed')})
  assert.ok((await entered).ok(),'Owner entry redeemed')
  await page.waitForURL(url=>!url.pathname.startsWith('/__dev/') && !url.pathname.startsWith('/auth/'))
  if (!previous) assert.ok(['/app','/setup'].includes(new URL(page.url()).pathname),'Development Open reached the owner workspace')
  await board(page,origin)
  const cookie = (await context.cookies(origin)).map(({name,value})=>name+'='+value).join('; ')
  const shop = publicDoor(origin,cookie)
  const state = await shop.state()
  assert.equal(state.actor.role,'owner')
  if (previous) {
   assert.notEqual(state.actor.id,previous.owner)
   assert.deepEqual(state.records.asset,previous.assets)
   assert.deepEqual(state.records.taxSettings,previous.tax)
   const replay = await browser.newPage()
   const refused = replay.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/__dev/key')
   await replay.goto(ready.openUrl).catch(()=>{throw Error('Local replay navigation failed')})
   assert.equal((await refused).status(),403,'Single-use preview Open cannot be replayed')
   console.log('Fresh owner, old session refused, Open replay refused, vehicle and tax settings restored at 1440 and 390')
  } else {
   const client = await page.request.get(origin+'/@vite/client')
   assert.ok(client.ok() && client.headers()['content-type']?.includes('javascript'),'The development server serves its Vite HMR client')
   assert.equal(Object.hasOwn(state.records,'asset'),false,'A fresh shop has no vehicle records')
   await shop.command('tax.configure',{ratePercent:7.5,partsTaxable:true,laborTaxable:false})
   const asset = await shop.command('asset.create',{customerName:'Juniper Cycles',customerEmail:'workshop@example.test',label:'Blue cargo bike',identifier:'CARGO-291'})
   const {records} = await shop.state()
   assert.equal(records.asset.length,1)
   assert.equal(records.asset[0].id,asset.id)
   assert.equal(records.taxSettings[0].ratePercent,7.5)
   console.log('Development Open reached the signed-in Shop Board at 1440 and 390. Saved tax settings and vehicle.')
   return {owner:state.actor.id, cookie, assets:records.asset, tax:records.taxSettings}
  }
 } finally { await browser.close() }
}
