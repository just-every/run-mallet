import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {chromium, expect} from '@playwright/test'
import {booking, installation} from './harness.mjs'

export async function tireTraceBrowser() {
 const h = await installation({
  entry: 'tests/dev-worker.ts', network: true, assets: true,
  bindings: {AUTH_LOCAL: 'true', RER_DEV_KEY: randomBytes(32).toString('base64url')},
 })
 let browser
 try {
  const {job} = await booking(h, {asset: await h.command('asset.create', {
   customerName: 'Avery Stone', customerEmail: 'avery@example.test', label: 'Honda CR-V', identifier: 'TIRE-ONE',
  })})
  const {job: other} = await booking(h, {
   startAt: '2026-10-20T09:00:00+10:00', endAt: '2026-10-20T10:00:00+10:00',
   asset: await h.command('asset.create', {
    customerName: 'Jamie Reed', customerEmail: 'jamie@example.test', label: 'Toyota RAV4', identifier: 'TIRE-TWO',
   }),
  })
  const sharedTin = 'AB1CD2EFH4226'
  const malformedTin = 'AC2CD2EFH5426'
  const saleDate = '2026-10-19'
  browser = await chromium.launch({headless: true, args: ['--use-mock-keychain', '--password-store=basic']})
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}})
  await context.addCookies(h.owner.split('; ').map(pair => {
   const split = pair.indexOf('=')
   return {name: pair.slice(0, split), value: pair.slice(split + 1), url: h.origin}
  }))
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const repairPath = id => '/app/jobs/' + id
  await page.goto(h.origin + repairPath(job.id))
  if (new URL(page.url()).pathname === '/setup') {
   await page.getByLabel('Sales tax rate (%)', {exact: true}).fill('0')
   await page.getByLabel('I confirm this owner account is ready to use.').check()
   await page.getByRole('button', {name: 'Finish setup', exact: true}).click()
   await page.goto(h.origin + repairPath(job.id))
  }

  const panel = page.locator('#installed-tires')
  const wheel = position => panel.getByRole('group', {name: new RegExp('^' + position)})
  const tinField = position => wheel(position).getByLabel('DOT tire identification number (TIN)', {exact: true})
  const lotField = position => wheel(position).getByLabel('Supplier lot (optional)', {exact: true})
  const save = async id => {
   await panel.getByRole('button', {name: 'Save installed tires'}).click()
   await expect(page).toHaveURL(h.origin + repairPath(id) + '#installed-tires')
  }
  await panel.getByLabel('Tire sale date').fill(saleDate)
  for (const position of ['Front left', 'Front right', 'Rear left', 'Rear right']) {
   await wheel(position).getByRole('checkbox', {name: 'Installed'}).check()
  }
  await tinField('Front left').pressSequentially('DOT AB1 CD2EFH 4226')
  await tinField('Front left').press('Enter')
  await expect(lotField('Front left')).toBeFocused()
  await lotField('Front left').fill('Shop-42')
  await tinField('Front right').fill(sharedTin)
  await lotField('Front right').fill('Shop-42')
  await lotField('Rear left').fill('Shop-42')
  await tinField('Rear right').fill(malformedTin)
  await save(job.id)
  await page.reload()
  await expect(panel.getByLabel('Tire sale date')).toHaveValue(saleDate)
  await expect(wheel('Front left')).toContainText('TIN recorded')
  await expect(wheel('Front right')).toContainText('TIN recorded')
  await expect(wheel('Rear left')).toContainText('Unresolved · TIN missing')
  await expect(wheel('Rear right')).toContainText('Unresolved · Malformed TIN')
  assert.equal(await panel.getByRole('checkbox', {checked: true}).count(), 4)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  await page.goto(h.origin + repairPath(other.id))
  await panel.getByLabel('Tire sale date').fill('2026-10-20')
  await wheel('Front left').getByRole('checkbox', {name: 'Installed'}).check()
  await tinField('Front left').fill('DOT AB1 4126')
  await lotField('Front left').fill('Shop-420')
  await save(other.id)
  assert.equal(await panel.getByRole('checkbox', {checked: true}).count(), 1)
  await expect(wheel('Front left')).toContainText('TIN recorded')
  await h.command('flow.close', {jobId: other.id, version: other.version, outcome: 'canceled', reason: 'Customer canceled the rest of the visit'})

  await page.setViewportSize({width: 390, height: 1000})
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.getByRole('link', {name: 'Stock & receiving'}).click()
  await page.getByRole('link', {name: 'Tire recall search'}).click()
  const search = async query => {
   await page.getByLabel('DOT TIN or supplier lot').fill(query)
   await page.getByRole('button', {name: 'Search recalls'}).click()
   await expect(page).toHaveURL(h.origin + '/app/inventory/tires?' + new URLSearchParams({q: query}))
  }
  const results = page.locator('section').filter({has: page.getByRole('heading', {name: 'Affected repairs and customers'})})
  const repair = results.getByRole('link', {name: job.title})
  await search('dot ab1 cd2efh 4226')
  await expect(repair).toHaveAttribute('href', repairPath(job.id) + '#installed-tires')
  await expect(results).toContainText('Avery Stone')
  await expect(results).toContainText('Honda CR-V')
  await expect(results).toContainText(saleDate)
  await expect(results).not.toContainText('Jamie Reed')
  await expect(results.getByRole('listitem')).toHaveText([
   'Front left · ' + sharedTin + ' · Lot Shop-42', 'Front right · ' + sharedTin + ' · Lot Shop-42',
  ])
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  await search('shop-42')
  await expect(repair).toHaveCount(1)
  await expect(results.getByRole('listitem')).toHaveCount(3)
  await expect(results).toContainText('Rear left · TIN unresolved')
  await expect(results).not.toContainText('Jamie Reed')
  await search(malformedTin)
  await expect(results).toContainText('No installed tires match this search.')

  await search('ab14126')
  await expect(results).toContainText('Jamie Reed')
  await expect(results.getByRole('listitem')).toHaveText(['Front left · AB14126 · Lot Shop-420'])
  await results.getByRole('link', {name: other.title}).click()
  await expect(page).toHaveURL(h.origin + repairPath(other.id) + '#installed-tires')
  await expect(panel).toContainText('Front left · AB14126 · Lot Shop-420')
  await expect(panel.getByRole('button', {name: 'Save installed tires'})).toHaveCount(0)
  assert.deepEqual(errors, [])
 } finally {
  await browser?.close()
  await h.close()
 }
}
