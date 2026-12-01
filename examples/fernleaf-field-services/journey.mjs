import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { archive, installation, restore, run } from '../../tests/harness.mjs'

test('Fernleaf books service and shares an estimate using its installed profile', async () => {
  await run(async h => {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ ignoreHTTPSErrors: true })
      await page.goto(h.origin + '/signin')
      await expect(page.locator('[data-rer-name]')).toHaveText('Fernleaf Field Services')
      assert.match(await page.locator('head').textContent(), /#24563D/i)

      await page.context().addCookies(h.owner.split('; ').map(pair => {
        const separator = pair.indexOf('=')
        return { name: pair.slice(0, separator), value: pair.slice(separator + 1), url: h.origin }
      }))
      await page.goto(h.origin + '/setup')
      await expect(page.locator('main')).toContainText('Fernleaf Field Services')
      await page.locator('[name=ratePercent]').fill('0')
      await page.locator('[name=confirm]').check()
      await page.getByRole('button', { name: 'Finish setup' }).click()
      await expect(page).toHaveURL(h.origin + '/app')

      const equipment = { customerName: 'Cedar Commons', label: 'Irrigation controller', identifier: 'CC-IRR-01', assetType: 'equipment' }
      await h.command('asset.create', { ...equipment, identifier: 'INVALID', category: 'Unknown route' }, { status: 400 })
      const other = await h.command('asset.create', { ...equipment, label: 'Legacy backflow valve', identifier: 'CC-IRR-02' })
      assert.equal(other.category, undefined)
      await page.goto(h.origin + '/app/customers?type=equipment#add')
      const create = page.locator('form').filter({ has: page.locator('input[name=command][value="asset.create"]') })
      await create.locator('[name=customerName]').fill(equipment.customerName)
      await create.locator('[name=customerEmail]').fill('grounds@example.test')
      await create.locator('[name=label]').fill(equipment.label)
      await create.locator('[name=identifier]').fill(equipment.identifier)
      await create.getByLabel('Service route').selectOption('East Portland')
      await create.getByRole('button', { name: 'Add asset' }).click()
      await expect(page).toHaveURL(/\/app\/assets\/[^/]+$/)
      const assetUrl = page.url()
      await expect(page.locator('dd')).toContainText('East Portland')

      await page.goto(h.origin + '/app/customers')
      await expect(page.getByRole('columnheader', { name: 'Service route' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Legacy backflow valve' })).toBeVisible()
      await page.getByRole('searchbox').fill('east portland')
      await page.getByRole('button', { name: 'Search', exact: true }).click()
      await expect(page.getByRole('link', { name: 'Irrigation controller' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Legacy backflow valve' })).toHaveCount(0)
      const exportPath = await page.getByRole('link', { name: 'Download asset register CSV' }).getAttribute('href')
      const csv = await h.request(exportPath)
      assert.equal(csv.status, 200)
      assert.equal(await csv.text(), '"Customer","Asset","Identifier","Service route","Visits"\r\n"Cedar Commons","Irrigation controller","CC-IRR-01","East Portland","0"\r\n')
      assert.equal((await h.request(exportPath, { as: '' })).status, 401)

      await page.goto(assetUrl)
      const book = page.locator('#book')
      const crew = book.locator('select[name=bayId]')
      await expect(book.locator('label:has(select[name=bayId])')).toContainText('Crew')
      await expect(crew.locator('option')).toHaveText(['Choose crew', 'North Crew', 'East Crew', 'West Crew'])
      await expect(crew).toHaveAttribute('required', '')
      await expect(crew).toHaveValue('')
      await crew.selectOption('East Crew')
      await expect(book.getByLabel('Crew lead')).toBeVisible()
      await book.getByLabel('Work requested').fill('Replace valve and test irrigation zones')
      await book.getByLabel('Start (with timezone)').fill('2026-10-19T09:00:00-07:00')
      await book.getByLabel('End (with timezone)').fill('2026-10-19T11:00:00-07:00')
      await book.getByRole('button', { name: 'Book visit' }).click()
      await expect(page).toHaveURL(/\/app\/jobs\/[^/]+$/)

      const saved = await h.state()
      const job = saved.records.job[0]
      assert.equal(job.bayId, 'East Crew')
      assert.equal(job.asset.category, 'East Portland')
      const lead = await h.person('another-lead@example.test')
      assert.equal((await h.request(exportPath, { as: lead.cookie })).status, 403)
      const overlap = await h.command('job.book', {
        assetId: other.id, version: other.version, bayId: job.bayId, technicianId: lead.id,
        title: 'Overlapping visit', startAt: job.startAt, endAt: job.endAt,
      }, { status: 409 })
      assert.equal(overlap.error, 'DISPATCH_CONFLICT')

      let estimate = await h.command('estimate.prepare', {
        jobId: job.id, version: job.version,
        lines: [{ kind: 'labor', description: 'Replace valve and test irrigation zones', quantity: 2, unitCents: 9500 }],
      })
      estimate = await h.command('estimate.approve', { estimateId: estimate.id, version: estimate.version, revision: 1 })
      await page.goto(h.origin + '/app/estimates/' + estimate.id + '/print')
      await expect(page.getByRole('heading', { name: 'Grounds service estimate' })).toBeVisible()
      await expect(page.locator('.print-sheet')).toContainText('Fernleaf Field Services')
      const introduction = 'Review the proposed grounds or irrigation work for your property before we schedule your crew.'
      await expect(page.locator('.print-sheet')).toContainText(introduction)

      await h.command('approvalLink.create', { estimateId: estimate.id, version: estimate.version, revision: 1 })
      const email = h.messages.at(-1)
      assert.match(email.subject, /^Fernleaf Field Services · Grounds service estimate/)
      assert.ok(email.text.includes(introduction))
      const approvalPath = new URL(email.text.match(/https?:\/\/[^\s]+\/approve\/[^\s]+/)[0]).pathname
      const customer = await browser.newPage({ ignoreHTTPSErrors: true })
      await customer.goto(h.origin + approvalPath)
      await expect(customer.locator('[data-rer-name]')).toHaveText('Fernleaf Field Services')
      await expect(customer.getByRole('heading', { name: 'Grounds service estimate' })).toBeVisible()
      await expect(customer.locator('main')).toContainText(introduction)
      await expect(customer.getByRole('button', { name: 'Sign and submit decision' })).toHaveCSS('background-color', 'rgb(36, 86, 61)')

      const backup = await archive(h)
      const fresh = await installation()
      try {
        await restore(fresh, backup)
        const recovered = await fresh.state()
        assert.equal(recovered.records.asset.find(asset => asset.id === job.assetId).category, 'East Portland')
        assert.equal(recovered.records.job[0].asset.category, 'East Portland')
      } finally {
        await fresh.close()
      }
    } finally {
      await browser.close()
    }
  }, { network: true, assets: true, secureNetwork: true })
})
