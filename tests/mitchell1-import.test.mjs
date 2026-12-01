import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { installation, run } from './harness.mjs'

const fixture = await readFile(new URL('./fixtures/mitchell1/Followup.csv', import.meta.url), 'utf8')
const format = 'mitchell1-followup-csv'
const previewPath = '/api/mallet/imports/preview'
const applyPath = '/api/mallet/imports/apply'
const journalPath = id => '/api/mallet/imports/journal?id=' + id
const inputFor = bytes => ({ format, csvBase64: Buffer.from(bytes).toString('base64') })

test('Mitchell 1 uploads Followup.csv, reviews mapped vehicles, resumes, replays and undoes', () => run(async h => {
  const csv = '\uFEFF' + fixture.replaceAll('\n', '\r\n')
  const input = inputFor(csv)
  const setup = await h.mf.dispatchFetch(h.origin + '/setup', {
    method: 'POST', body: new URLSearchParams({ confirm: 'yes', ratePercent: '0' }),
    headers: { origin: h.origin, cookie: h.owner }, redirect: 'manual',
  })
  assert.equal(setup.status, 303)
  const door = await h.request('/app/move-in')
  assert.equal(door.status, 200)
  assert.match(await door.text(), /Mitchell 1 Manager SE/)

  const file = new FormData()
  file.set('followup', new Blob([csv], { type: 'text/csv' }), 'Followup.csv')
  const upload = new Request(h.origin + '/app/move-in/mitchell1/preview', {
    method: 'POST', body: file, headers: { origin: h.origin, cookie: h.owner },
  })
  const uploaded = await h.mf.dispatchFetch(upload.url, {
    method: upload.method, headers: upload.headers, body: await upload.arrayBuffer(),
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
