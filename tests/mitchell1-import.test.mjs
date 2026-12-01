import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { archive, installation, restore, run } from './harness.mjs'

const fixture = await readFile(new URL('./fixtures/mitchell1/Followup.csv', import.meta.url), 'utf8')
const format = 'mitchell1-followup-csv'
const previewPath = '/api/mallet/imports/preview'
const applyPath = '/api/mallet/imports/apply'
const journalPath = id => '/api/mallet/imports/journal?id=' + id
const inputFor = bytes => ({ format, csvBase64: Buffer.from(bytes).toString('base64') })

async function finishSetup(h) {
  const setup = await h.mf.dispatchFetch(h.origin + '/setup', {
    method: 'POST', body: new URLSearchParams({ confirm: 'yes', ratePercent: '0' }),
    headers: { origin: h.origin, cookie: h.owner }, redirect: 'manual',
  })
  assert.equal(setup.status, 303)
}

test('Mitchell 1 uploads Followup.csv, reviews mapped vehicles, resumes, replays and undoes', () => run(async h => {
  const csv = '\uFEFF' + fixture.replaceAll('\n', '\r\n')
  const input = inputFor(csv)
  await finishSetup(h)
  const door = await h.request('/app/move-in')
  assert.equal(door.status, 200)
  assert.match(await door.text(), /Mitchell 1 Manager SE/)

  const file = new FormData()
  file.set('followup', new Blob([csv], { type: 'text/csv' }), 'Followup.csv')
  const upload = new Request(h.origin + '/app/move-in/mitchell1/preview', {
    method: 'POST', body: file, headers: { origin: h.origin, cookie: h.owner },
  })
  const uploadBytes = await upload.arrayBuffer()
  const member = await h.person('upload-technician@example.test')
  for (const [cookie, origin, status] of [[null, h.origin, 303], [member.cookie, h.origin, 403], [h.owner, 'https://other.test', 403]]) {
    const headers = new Headers(upload.headers)
    if (cookie) headers.set('cookie', cookie)
    else headers.delete('cookie')
    headers.set('origin', origin)
    const denied = await h.mf.dispatchFetch(upload.url, {
      method: upload.method, headers, body: uploadBytes, redirect: 'manual',
    })
    assert.equal(denied.status, status)
  }
  const uploaded = await h.mf.dispatchFetch(upload.url, {
    method: upload.method, headers: upload.headers, body: uploadBytes,
  })
  assert.equal(uploaded.status, 200)
  const review = await uploaded.text()
  assert.match(review, /12 vehicles in this plan/)
  assert.match(review, /Eastside &quot;Mobile&quot;, LLC/)
  assert.match(review, /CSV record 14: Skipped/)
  assert.match(review, /CSV record 15: Skipped/)
  assert.match(review, /CSV record 16: Repeated row/)
  assert.match(review, /Imported without an email/)

  const plan = await h.api(previewPath, input)
  assert.equal(plan.counts.duplicates, 1)
  assert.equal(plan.counts.effects, 12)
  assert.equal((await h.state()).records.asset, undefined)
  assert.equal((await (await h.mf.getD1Database('DB')).prepare('SELECT count(*) AS count FROM ik_jobs').first()).count, 0)
  const form = new URLSearchParams()
  for (const name of ['format', 'csvBase64', 'fingerprint'])
    form.set(name, review.match(new RegExp(`name="${name}" value="([^"]+)"`))[1])
  assert.equal(form.get('fingerprint'), plan.fingerprint)
  assert.equal(form.get('csvBase64'), input.csvBase64)
  const changed = inputFor(csv.replaceAll('8/1/2026', '8/9/2026'))
  const stale = await h.api(applyPath, { ...changed, fingerprint: plan.fingerprint }, { status: 409 })
  assert.equal(stale.error, 'IMPORT_REVIEW_CHANGED')

  form.set('confirm', 'yes')
  const applied = await h.mf.dispatchFetch(h.origin + '/app/move-in/apply', {
    method: 'POST', body: form, headers: { origin: h.origin, cookie: h.owner }, redirect: 'manual',
  })
  assert.equal(applied.status, 303)
  const id = new URL(applied.headers.get('location'), h.origin).searchParams.get('id')
  const first = await h.api(journalPath(id))
  assert.equal(first.job.checkpoint, 10)
  assert.deepEqual(first.links, plan.links)
  const completed = await h.api('/api/mallet/imports/resume', { id })
  assert.equal(completed.state, 'completed')
  assert.equal(completed.checkpoint, 12)
  assert.deepEqual(await h.api(applyPath, { ...input, fingerprint: plan.fingerprint }), completed)

  const assets = (await h.state()).records.asset
  assert.equal(assets.length, 12)
  function vehicle(sourceId) {
    const link = plan.links.find(item => item.assetSourceId === sourceId)
    return assets.find(asset => asset.id === link.targetId)
  }
  const firstVehicle = vehicle('801')
  assert.deepEqual({
    label: firstVehicle.label, identifier: firstVehicle.identifier, name: firstVehicle.customerName,
    email: firstVehicle.customerEmail, createdAt: firstVehicle.createdAt, visits: firstVehicle.visits,
  }, {
    label: '2018 Honda CR-V', identifier: 'MTL-801', name: 'María Muñoz',
    email: 'maria@example.test', createdAt: '1970-01-01T00:00:00.000Z', visits: [],
  })
  assert.equal(vehicle('802').identifier, 'VAN-02')
  assert.equal(vehicle('802').customerName, 'Eastside "Mobile", LLC')
  assert.equal(vehicle('803').identifier, 'MTL-803')
  assert.equal(vehicle('804').customerEmail, '')
  assert.equal(vehicle('805').customerEmail, '')
  assert.equal(plan.links.find(link => link.assetSourceId === '802').customerSourceIdentity,
    plan.links.find(link => link.assetSourceId === '803').customerSourceIdentity)
  const journal = await h.api(journalPath(id))
  assert.equal(journal.originals[0].name, 'Followup.csv')
  assert.equal(journal.originals[0].original.base64, input.csvBase64)
  const firstSource = journal.plan.entries.find(entry => entry.source.sourceId === '801').source.payload
  assert.equal(firstSource.LastInDate, '8/1/2026')
  assert.equal(firstSource.Remarks, 'Oil change, rotate tires')
  const fleetSource = journal.plan.entries.find(entry => entry.source.sourceId === '802').source.payload
  assert.equal(fleetSource.Remarks, 'Fleet contact:\r\nCall before pickup')

  let undone = await h.api('/api/mallet/imports/undo', { id })
  while (undone.state === 'undoing') undone = await h.api('/api/mallet/imports/undo', { id })
  assert.equal(undone.state, 'undone')
  assert.equal((await h.state()).records.asset, undefined)
}))

test('Mitchell 1 refuses conflicting or malformed exports and keeps installations isolated', () => run(async h => {
  const input = inputFor(fixture)
  const wrongHeaders = await h.api(previewPath, inputFor(fixture.replace('VehicleId', 'Vehicle ID')), { status: 400 })
  assert.equal(wrongHeaders.error, 'IMPORT_CSV_HEADERS')
  const malformed = await h.api(previewPath, inputFor(fixture + '"unterminated'), { status: 400 })
  assert.match(malformed.message, /malformed quoting/)
  const conflict = await h.api(previewPath, inputFor(fixture.replace('402,803,2019', '402,802,2019')), { status: 400 })
  assert.match(conflict.message, /same VehicleId/)
  const duplicatePlate = await h.api(previewPath, inputFor(fixture.replace('MTL-803', 'mtl-801')), { status: 400 })
  assert.equal(duplicatePlate.error, 'IMPORT_DUPLICATE_IDENTIFIER')
  assert.equal((await h.state()).records.asset, undefined)

  const [header, first] = fixture.split('\n')
  const windows = Buffer.from(header + '\r\n' + first + '\r\n', 'latin1')
  const windowsPlan = await h.api(previewPath, inputFor(windows))
  assert.equal(windowsPlan.plan.entries[0].effects[0].value.customerName, 'María Muñoz')

  const member = await h.person('technician@example.test')
  await h.api(previewPath, input, { as: member.cookie, status: 403 })
  const plan = await h.api(previewPath, input)
  const reviewed = { ...input, fingerprint: plan.fingerprint }
  await h.api(applyPath, reviewed, { as: member.cookie, status: 403 })
  const job = await h.api(applyPath, reviewed)
  const other = await installation({ bindings: { OWNER_EMAIL: 'other-owner@example.test' } })
  try {
    await other.api(journalPath(job.id), undefined, { as: h.owner, status: 401 })
    await other.api(journalPath(job.id), undefined, { status: 409 })
    await other.api('/api/mallet/imports/resume', { id: job.id }, { status: 409 })
    await other.api('/api/mallet/imports/undo', { id: job.id }, { status: 409 })
    assert.equal((await other.state()).records.asset, undefined)

    const otherPlan = await other.api(previewPath, input)
    const otherJob = await other.api(applyPath, { ...input, fingerprint: otherPlan.fingerprint })
    assert.notEqual(otherJob.id, job.id)
    await other.api('/api/mallet/imports/resume', { id: otherJob.id })
    const erasedId = otherPlan.links.find(link => link.assetSourceId === '801').targetId
    await other.command('asset.erase', { assetId: erasedId, confirm: 'ERASE' })
    const retained = await other.api(journalPath(otherJob.id))
    assert.equal(retained.originals[0].original.reason, 'unavailable-after-erasure')
    let undone = await other.api('/api/mallet/imports/undo', { id: otherJob.id })
    while (undone.state === 'undoing') undone = await other.api('/api/mallet/imports/undo', { id: otherJob.id })
    assert.equal(undone.state, 'undone')
    assert.equal((await other.state()).records.asset, undefined)
    assert.equal((await h.state()).records.asset.length, 10)
  } finally {
    await other.close()
  }
}))

test('Mitchell 1 rejects a newly conflicting review before writing any batch', () => run(async h => {
  const [header, first] = fixture.split('\n')
  const earlier = inputFor(header + '\n' + first + '\n')
  const freshRows = Array.from({ length: 10 }, (_, index) =>
    first.replaceAll('801', String(901 + index)))
  const changed = first.replaceAll('8/1/2026', '8/9/2026')
  const overlap = inputFor([header, ...freshRows, changed].join('\n'))
  const review = await h.api(previewPath, overlap)
  const earlierReview = await h.api(previewPath, earlier)
  const job = await h.api(applyPath, { ...earlier, fingerprint: earlierReview.fingerprint })
  assert.equal(job.state, 'completed')

  const conflict = await h.api(previewPath, overlap, { status: 409 })
  assert.equal(conflict.error, 'SOURCE_ID_CONTENT_CONFLICT')
  assert.match(conflict.message, /CSV record 12/)
  const applyConflict = await h.api(applyPath, { ...overlap, fingerprint: review.fingerprint }, { status: 409 })
  assert.equal(applyConflict.error, conflict.error)
  assert.deepEqual((await h.state()).records.asset.map(asset => asset.identifier), ['MTL-801'])
  const db = await h.mf.getD1Database('DB')
  assert.equal((await db.prepare('SELECT count(*) AS count FROM ik_jobs').first()).count, 1)
}))

test('Mitchell 1 applies and retains an export at the documented row limit', () => run(async h => {
  const [header, first] = fixture.split('\n')
  const rows = Array.from({ length: 100 }, (_, index) =>
    first.replaceAll('801', String(1001 + index)).replace('Oil change, rotate tires', 'Service note '.repeat(73)))
  const csv = [header, ...rows].join('\r\n')
  const input = inputFor(csv)
  const rejected = await h.api(previewPath, inputFor(csv + '\r\n' + first), { status: 400 })
  assert.equal(rejected.error, 'IMPORT_CSV_LIMIT')
  const plan = await h.api(previewPath, input)
  assert.equal(plan.counts.effects, 100)
  let job = await h.api(applyPath, { ...input, fingerprint: plan.fingerprint })
  for (let checkpoint = 10; checkpoint < 100; checkpoint += 10) {
    assert.equal(job.checkpoint, checkpoint)
    job = await h.api('/api/mallet/imports/resume', { id: job.id })
  }
  assert.equal(job.state, 'completed')
  assert.equal(job.checkpoint, 100)
  const retained = await h.api(journalPath(job.id))
  assert.equal(retained.originals[0].original.base64, input.csvBase64)
  assert.equal((await h.state()).records.asset.length, 100)
}))

test('Mallet can roll back an interrupted Mitchell 1 import without deleting a native vehicle', () => run(async h => {
  await finishSetup(h)
  const [header, first] = fixture.split('\n')
  const rows = Array.from({ length: 11 }, (_, index) => first.replaceAll('801', String(901 + index)))
  const input = inputFor([header, ...rows].join('\n'))
  const plan = await h.api(previewPath, input)
  const job = await h.api(applyPath, { ...input, fingerprint: plan.fingerprint })
  assert.equal(job.checkpoint, 10)
  const identifier = plan.plan.entries[10].effects[0].value.identifier
  const native = await h.command('asset.create', {
    label: 'Shop vehicle', identifier, customerName: 'Shop owner', customerEmail: 'shop@example.test',
  })
  const conflict = await h.api('/api/mallet/imports/resume', { id: job.id }, { status: 409 })
  assert.equal(conflict.error, 'IMPORT_DUPLICATE_IDENTIFIER')
  const notFound = await h.api('/api/mallet/imports/nested/preview', input, { status: 404 })
  assert.equal(notFound.error, 'not_found')
  const journal = await h.request('/app/move-in/journal?id=' + job.id)
  assert.equal(journal.status, 200)
  assert.match(await journal.text(), /Stop and roll back this import/)
  const rolledBack = await h.mf.dispatchFetch(h.origin + '/app/move-in/rollback', {
    method: 'POST', body: new URLSearchParams({ id: job.id }),
    headers: { origin: h.origin, cookie: h.owner }, redirect: 'manual',
  })
  assert.equal(rolledBack.status, 303)
  assert.equal((await h.api(journalPath(job.id))).job.state, 'rolled_back')
  assert.deepEqual((await h.state()).records.asset, [native])
}))

test('Mitchell 1 custody survives restore and personal erasure covers the customer across files', () => run(async h => {
  const [header, first] = fixture.split('\n')
  const skipped = first.replace('MTL-801', '')
  const second = first.replaceAll('801', '902').replace('2018,Honda,CR-V', '2021,Ford,Escape')
  const unrelated = first.replaceAll('801', '903').replace(',401,', ',403,')
    .replace('María,Muñoz', 'Zoë,Nielsen').replace('maria@example.test', 'zoe@example.test')
  const inputs = [[first], [second], [skipped, unrelated]].map(rows => inputFor([header, ...rows].join('\n')))
  const jobs = []
  for (const input of inputs) {
    const plan = await h.api(previewPath, input)
    jobs.push(await h.api(applyPath, { ...input, fingerprint: plan.fingerprint }))
  }
  const fresh = await installation({ bindings: { OWNER_EMAIL: 'restore-owner@example.test' } })
  try {
    await restore(fresh, await archive(h))
    await finishSetup(fresh)
    for (const [index, job] of jobs.entries())
      assert.equal((await fresh.api(journalPath(job.id))).originals[0].original.base64, inputs[index].csvBase64)
    const contact = await fresh.command('contact.save', {
      name: 'María Muñoz', email: 'maria@example.test', phone: '', communication: 'none', notes: 'Imported contact',
    })
    const account = await fresh.command('customer.save', {
      name: contact.name, kind: 'person', contactIds: [contact.id], payerId: contact.id,
      billingContactId: contact.id, taxStatus: 'unknown', notes: 'Imported customer',
    })
    async function link(identifier) {
      const asset = (await fresh.state()).records.asset.find(row => row.identifier === identifier)
      const currentAccount = (await fresh.state()).records.customerAccount.find(row => row.id === account.id)
      await fresh.command('customer.linkAsset', {
        assetId: asset.id, version: asset.version, customerId: account.id, customerVersion: currentAccount.version,
        reason: 'Confirmed the Mitchell 1 customer ID',
      })
    }
    async function erase(status = 200) {
      const input = { customerId: account.id, categories: ['personal', 'import'] }
      const preview = await fresh.command('retention.preview', input)
      return fresh.command('customer.erase', {
        ...input, fingerprint: preview.fingerprint, consent: true, confirm: 'ERASE',
        reason: 'Customer requested personal erasure', consentEvidence: 'Request recorded by the owner',
      }, { status })
    }
    await link('MTL-801')
    assert.equal((await erase(409)).error, 'IMPORT_CUSTOMER_SCOPE')
    assert.equal((await fresh.api(journalPath(jobs[2].id))).originals[0].original.base64, inputs[2].csvBase64)

    await link('MTL-902')
    assert.equal((await erase()).phase, 'complete')
    for (const job of jobs) {
      const retained = await fresh.api(journalPath(job.id))
      assert.equal(retained.originals[0].original.reason, 'unavailable-after-erasure')
      assert.doesNotMatch(JSON.stringify(retained), /maria@example\.test/)
    }
    const page = await fresh.request('/app/move-in/journal?id=' + jobs[2].id)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /1 original unavailable/)
    const other = (await fresh.state()).records.asset.find(asset => asset.identifier === 'MTL-903')
    assert.equal(other.customerEmail, 'zoe@example.test')
  } finally {
    await fresh.close()
  }
}))
