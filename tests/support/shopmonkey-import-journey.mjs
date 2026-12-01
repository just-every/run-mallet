import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { read, utils, write } from 'xlsx'
import { archive, booking, installation, restore, run } from '../harness.mjs'
import { shopSetup } from './diagnosis-journey.mjs'

const fixture = new URL('../fixtures/shopmonkey/paid-invoices.xls', import.meta.url)
const uploadPath = '/app/move-in/shopmonkey/preview'
const applyPath = '/app/move-in/shopmonkey/apply'
const api = '/api/mallet/imports'
const shopmonkeyApi = api + '/shopmonkey'
const assets = async workshop => (await workshop.state()).records.asset ?? []

function workbookInput(rows) {
  const workbook = utils.book_new()
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), 'Paid Invoices')
  return { shopmonkeyWorkbook: write(workbook, { bookType: 'xlsx', type: 'buffer', compression: true }).toString('base64') }
}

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
      await shopSetup(outsider)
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
      assert.match(html, /11 vehicles in this review/)
      assert.match(html, /Row 10: Skipped/)
      const plan = await shop.api(shopmonkeyApi + '/preview', input)
      assert.match(html, new RegExp(plan.fingerprint))
      assert.match(html, /Columns kept in the original workbook/)
      assert.match(html, /Column P \(Total\) stays in the original workbook only/)
      assert.equal(plan.counts.effects, 11)
      assert.deepEqual(plan.diagnostics.filter(item => item.location.row).map(item => [item.location.row, item.code]), [
        [4, 'SHOPMONKEY_DUPLICATE'],
        [8, 'SHOPMONKEY_INCOMPLETE'],
        [9, 'SHOPMONKEY_INCOMPLETE'],
        [10, 'SHOPMONKEY_CONFLICT'],
        [11, 'SHOPMONKEY_CONFLICT'],
        [14, 'SHOPMONKEY_PLATE_WITH_VIN'],
      ])
      assert.equal(plan.diagnostics.filter(item => item.code === 'SHOPMONKEY_ORIGINAL_ONLY').length, 10)
      assert.deepEqual(await assets(shop), [], 'Preview performs no native writes')
      const db = await shop.mf.getD1Database('DB')
      assert.equal((await db.prepare('SELECT count(*) AS total FROM ik_jobs').first()).total, 0)

      const workbook = read(exportBytes)
      const [columnNames, firstInvoice] = utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 })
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
      const downloadPath = '/app/move-in/shopmonkey/original?id=' + jobId
      assert.match(await (await shop.request(journalPath)).text(), /Download original Shopmonkey workbook/)
      const download = await shop.request(downloadPath)
      assert.equal(download.status, 200)
      assert.match(download.headers.get('content-disposition'), /attachment; filename="shopmonkey-paid-invoices\.xls"/)
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), exportBytes)
      assert.equal((await outsider.request(downloadPath)).status, 409)
      assert.equal((await shop.request(downloadPath, { as: member.cookie })).status, 403)
      assert.deepEqual(await shop.api(shopmonkeyApi + '/apply', { ...input, fingerprint: plan.fingerprint }), job)
      assert.deepEqual(await assets(shop), records)
      await outsider.api(api + '/journal?id=' + jobId, undefined, { status: 409 })
      await outsider.api(api + '/undo', { id: jobId }, { status: 409 })
      await shop.api(api + '/journal?id=' + jobId, undefined, { as: outsider.owner, status: 401 })
      assert.deepEqual(await assets(outsider), [otherVehicle])

      const changed = [...firstInvoice]
      changed[4] = 'Changed vehicle description'
      const different = workbookInput([columnNames, changed])
      assert.equal((await shop.api(shopmonkeyApi + '/preview', different, { status: 409 })).error, 'SHOPMONKEY_SOURCE_CONFLICT')
      const overlap = workbookInput([columnNames, firstInvoice])
      const overlapPlan = await shop.api(shopmonkeyApi + '/preview', overlap)
      assert.ok(overlapPlan.diagnostics.some(item => item.code === 'SHOPMONKEY_REUSED'))
      const overlapJob = await shop.api(shopmonkeyApi + '/apply', { ...overlap, fingerprint: overlapPlan.fingerprint })
      assert.equal(overlapJob.state, 'completed')
      assert.ok((await shop.api(shopmonkeyApi + '/preview', overlap)).diagnostics.some(item => item.code === 'SHOPMONKEY_EXISTING_JOB'))
      assert.deepEqual(await assets(shop), records)
      await shop.api(api + '/undo', { id: overlapJob.id })
      assert.deepEqual(await assets(shop), records, 'Undoing a reused row preserves the original registration')
      assert.ok((await shop.api(shopmonkeyApi + '/preview', overlap)).diagnostics.some(item => item.code === 'SHOPMONKEY_JOB_REVERSAL'))

      const recovery = await installation()
      try {
        await restore(recovery, await archive(shop))
        const restoredJournal = await recovery.api(api + '/journal?id=' + jobId)
        assert.deepEqual(restoredJournal.originals, journal.originals)
        const asset = (await assets(recovery)).find(item => item.identifier === firstInvoice[5])
        const { job: visit } = await booking(recovery, { asset })
        assert.equal(visit.assetId, asset.id)
        const nextExport = workbookInput([columnNames, [...firstInvoice.slice(0, 8), '2026-11-01']])
        assert.equal((await recovery.api(shopmonkeyApi + '/preview', nextExport, { status: 409 })).error, 'SHOPMONKEY_NATIVE_CONFLICT')
        let reversal
        for (let batch = 0; batch < 3; batch++) {
          reversal = await recovery.request(api + '/undo', { method: 'POST', body: { id: jobId } })
          if (reversal.status === 409) break
          assert.equal(reversal.status, 200)
          assert.equal((await reversal.json()).state, 'undoing')
        }
        assert.equal(reversal.status, 409)
        assert.ok((await assets(recovery)).some(item => item.id === asset.id && item.visits.includes(visit.id)))
        const currentAsset = (await assets(recovery)).find(item => item.id === asset.id)
        const contact = await recovery.command('contact.save', { name: asset.customerName, communication: 'none' })
        const account = await recovery.command('customer.save', {
          name: asset.customerName, kind: 'person', contactIds: [contact.id],
          payerId: contact.id, billingContactId: contact.id, taxStatus: 'unknown',
        })
        await recovery.command('customer.linkAsset', {
          assetId: currentAsset.id, version: currentAsset.version, customerId: account.id,
          customerVersion: account.version, reason: 'Reviewed source customer and vehicle',
        })
        const exported = await recovery.command('customer.export', { customerId: account.id })
        assert.deepEqual(exported.imports.find(item => item.job.id === jobId).originals, journal.originals)
        const categories = ['personal', 'import']
        const retention = await recovery.command('retention.preview', { customerId: account.id, categories })
        const erasure = await recovery.command('customer.erase', {
          customerId: account.id, categories, fingerprint: retention.fingerprint, consent: true,
          confirm: 'ERASE', reason: 'Verified customer erasure request', consentEvidence: 'Synthetic signed request',
        })
        assert.ok(erasure.importReceipts.length > 0)
        assert.equal((await recovery.api(api + '/journal?id=' + jobId)).originals[0].original.status, 'unavailable')
      } finally {
        await recovery.close()
      }
      const forgotten = registered.get('000812')
      await shop.command('asset.erase', { assetId: forgotten.id, confirm: 'ERASE' })
      const redacted = await shop.api(api + '/journal?id=' + jobId)
      assert.equal(redacted.originals[0].original.status, 'unavailable')
      assert.equal((await shop.request(downloadPath)).status, 410)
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
