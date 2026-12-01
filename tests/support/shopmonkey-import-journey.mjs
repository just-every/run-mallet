import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { read, utils, write } from 'xlsx'
import { installation, run } from '../harness.mjs'
import { shopSetup } from './diagnosis-journey.mjs'

const fixture = new URL('../fixtures/shopmonkey/paid-invoices.xls', import.meta.url)
const uploadPath = '/app/move-in/shopmonkey/preview'
const applyPath = '/app/move-in/shopmonkey/apply'
const api = '/api/mallet/imports'
const shopmonkeyApi = api + '/shopmonkey'
const assets = async workshop => (await workshop.state()).records.asset ?? []

async function htmlRequest(workshop, path, body) {
  const request = new Request(workshop.origin + path, { method: 'POST', body })
  return workshop.mf.dispatchFetch(workshop.origin + path, {
    method: 'POST', body: await request.arrayBuffer(), redirect: 'manual',
    headers: {
      origin: workshop.origin, cookie: workshop.owner, 'content-type': request.headers.get('content-type'),
    },
  })
}

export async function shopmonkeyImportJourney() {
  const exportBytes = await readFile(fixture)
  const input = { shopmonkeyWorkbook: exportBytes.toString('base64') }
  await run(async shop => {
    await shopSetup(shop)
    const outsider = await installation({ bindings: { OWNER_EMAIL: 'other-shop@example.test' } })
    try {
      const otherVehicle = await outsider.command('asset.create', {
        customerName: 'Other Company', customerEmail: 'fleet@example.test',
        label: 'Toyota RAV4', identifier: '2T3P1RFV7MC183614',
      })
      const member = await shop.person('tech@example.test')
      await shop.api(shopmonkeyApi + '/preview', input, { as: member.cookie, status: 403 })
      await shop.api(shopmonkeyApi + '/preview', input, { status: 403, headers: { origin: 'https://another-shop.test' } })
      assert.equal((await outsider.api(shopmonkeyApi + '/preview', input, { status: 409 })).error, 'IMPORT_DUPLICATE_IDENTIFIER')
      const entry = await shop.request('/app/move-in')
      assert.equal(entry.status, 200)
      assert.match(await entry.text(), /Shopmonkey Paid Invoices/)

      const upload = new FormData()
      upload.set('workbook', new Blob([exportBytes]), 'paid-invoices.xls')
      const review = await htmlRequest(shop, uploadPath, upload)
      const html = await review.text()
      assert.equal(review.status, 200, html.match(/<p role="alert">([^<]+)</)?.[1])
      assert.match(html, /11 vehicles to import/)
      assert.match(html, /Row 10: Skipped/)
      const plan = await shop.api(shopmonkeyApi + '/preview', input)
      assert.match(html, new RegExp(plan.fingerprint))
      assert.equal(plan.counts.effects, 11)
      assert.deepEqual(plan.diagnostics.map(item => [item.location.row, item.code]), [
        [4, 'SHOPMONKEY_DUPLICATE'],
        [8, 'SHOPMONKEY_INCOMPLETE'],
        [9, 'SHOPMONKEY_INCOMPLETE'],
        [10, 'SHOPMONKEY_CONFLICT'],
        [11, 'SHOPMONKEY_CONFLICT'],
        [14, 'SHOPMONKEY_PLATE_WITH_VIN'],
      ])
      assert.deepEqual(await assets(shop), [], 'Preview performs no native writes')
      const db = await shop.mf.getD1Database('DB')
      assert.equal((await db.prepare('SELECT count(*) AS total FROM ik_jobs').first()).total, 0)

      const workbook = read(exportBytes)
      const xlsx = { shopmonkeyWorkbook: write(workbook, { bookType: 'xlsx', type: 'buffer', compression: true }).toString('base64') }
      const xlsxPlan = await shop.api(shopmonkeyApi + '/preview', xlsx)
      const effects = plan => plan.plan.entries.flatMap(entry => entry.effects)
      assert.deepEqual(effects(xlsxPlan), effects(plan))
      assert.equal((await shop.api(shopmonkeyApi + '/apply', { ...xlsx, fingerprint: plan.fingerprint }, { status: 409 })).error, 'IMPORT_REVIEW_CHANGED')
      assert.equal((await shop.api(shopmonkeyApi + '/preview', { shopmonkeyWorkbook: Buffer.from('Order #,Vehicle').toString('base64') }, { status: 400 })).error, 'IMPORT_FILE')
      const large = utils.book_new()
      utils.book_append_sheet(large, utils.aoa_to_sheet(Array.from({ length: 80 }, () => ['a'.repeat(30_000)])), 'Paid Invoices')
      const oversized = write(large, { bookType: 'xlsx', type: 'buffer', compression: true })
      assert.ok(oversized.length < 128 * 1024, 'Oversized when expanded only')
      assert.equal((await shop.api(shopmonkeyApi + '/preview', { shopmonkeyWorkbook: oversized.toString('base64') }, { status: 400 })).error, 'IMPORT_FILE')
      assert.deepEqual(await assets(shop), [])

      const approval = new URLSearchParams({ ...input, fingerprint: plan.fingerprint })
      const refused = await htmlRequest(shop, applyPath, approval)
      assert.equal(refused.status, 400)
      approval.set('confirm', 'yes')
      const approved = await htmlRequest(shop, applyPath, approval)
      assert.equal(approved.status, 303, await approved.text())
      const journalPath = approved.headers.get('location')
      const jobId = new URL(journalPath, shop.origin).searchParams.get('id')
      const during = await shop.request(journalPath)
      assert.equal(during.status, 200)
      assert.match(await during.text(), /Continue approved import/)
      const job = await shop.api(api + '/resume', { id: jobId })
      assert.equal(job.state, 'completed')

      const records = await assets(shop)
      const registered = new Map(records.map(asset => [asset.identifier, asset]))
      assert.equal(records.length, 11)
      assert.deepEqual(Object.fromEntries(records.map(({ identifier, customerName }) => [identifier, customerName])), {
        '2T3P1RFV7MC183614': 'Ana María O’Neil',
        '1FTBR1C84KKA20173': 'Díaz, Fleet & Sons "East"',
        '000812': 'Éloïse Ng',
        '1HGCR2F73HA125185': '李 小華',
        'JM3KE4CY5G0745092': 'Téa Roy',
        'KM8KNDAF0PU152348': 'Jo',
        '1G1FW6S06N4115574': 'Noor Rahman',
        '5N1AT2MV0FC825047': 'Ana María O’Neil',
        '5XYK3CDF6RG194562': 'Adèle Ferreira',
        'WVWDB7AJ8DW076230': 'Tobias Cruz',
        '1FMCU9DZ6MUA30941': 'Sam Mendoza',
      })
      assert.equal(registered.get('2T3P1RFV7MC183614').label, '2021 Toyota RAV4 XLE')
      for (const asset of records) {
        assert.equal(asset.assetType, 'vehicle')
        assert.equal(asset.customerEmail, '')
        assert.equal(asset.version, 1)
        assert.deepEqual(asset.visits, [])
      }
      assert.equal((await shop.state()).records.invoice, undefined)

      const journal = await shop.api(api + '/journal?id=' + jobId)
      assert.equal(journal.originals[0].name, 'shopmonkey-paid-invoices.xls')
      assert.deepEqual(Buffer.from(journal.originals[0].original.base64, 'base64'), exportBytes)
      assert.deepEqual(await shop.api(shopmonkeyApi + '/apply', { ...input, fingerprint: plan.fingerprint }), job)
      assert.deepEqual(await assets(shop), records)
      await outsider.api(api + '/journal?id=' + jobId, undefined, { status: 409 })
      await outsider.api(api + '/undo', { id: jobId }, { status: 409 })
      await shop.api(api + '/journal?id=' + jobId, undefined, { as: outsider.owner, status: 401 })
      assert.deepEqual(await assets(outsider), [otherVehicle])
      const forgotten = registered.get('000812')
      await shop.command('asset.erase', { assetId: forgotten.id, confirm: 'ERASE' })
      const redacted = await shop.api(api + '/journal?id=' + jobId)
      assert.equal(redacted.originals[0].original.status, 'unavailable')
      assert.ok(!JSON.stringify(redacted).includes('Éloïse'))
      let undone = await shop.api(api + '/undo', { id: jobId })
      while (undone.state === 'undoing') undone = await shop.api(api + '/undo', { id: jobId })
      assert.equal(undone.state, 'undone')
      assert.deepEqual(await assets(shop), [])
    } finally {
      await outsider.close()
    }
  })
}
