import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {seedDefaults} from '@runeditrun/rer/internal/cli/seed-defaults.mjs'
import {archive, restore, run} from './harness.mjs'
import {bookingPost, bookingService, holdFields} from './support/booking-journey.mjs'

const example = new URL('../examples/juniper-legal/', import.meta.url)
const substitutions = {
  [fileURLToPath(new URL('../src/branding.json', import.meta.url))]: new URL('branding.json', example),
  [fileURLToPath(new URL('../src/mallet/profile.json', import.meta.url))]: new URL('profile.json', example),
}
const juniperEdition = {
  name: 'juniper-legal-profile',
  setup(plugin) {
    plugin.onLoad({filter: /\/(?:branding|profile)\.json$/}, async ({path}) => {
      if (substitutions[path]) return {contents: await readFile(substitutions[path], 'utf8'), loader: 'json'}
    })
  },
}

test('a business profile supplies branding, matter categories and consultation defaults', () => run(async h => {
  const form = (path, body) => h.mf.dispatchFetch(h.origin + path, {
    method: 'POST', redirect: 'manual',
    headers: {origin: h.origin, 'content-type': 'application/x-www-form-urlencoded', cookie: h.owner},
    body: new URLSearchParams(body),
  })

  const lobby = await h.request('/', {as: ''})
  assert.equal(lobby.status, 200)
  assert.match(lobby.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(await lobby.text(), /Juniper Legal is a Toronto employment-law firm/)
  const head = await h.request('/', {method: 'HEAD', as: ''})
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')

  const setup = await (await h.request('/setup')).text()
  assert.match(setup, /Review your owner account before opening Juniper Legal/)
  assert.doesNotMatch(setup, /Sales tax rate/)
  assert.equal((await form('/setup', {displayName: 'Morgan Workshop', confirm: 'yes'})).status, 303)
  assert.equal((await h.request('/app')).headers.get('location'), '/app/customers')

  const register = await (await h.request('/app/customers')).text()
  assert.match(register, /Matter register · Juniper Legal/)
  assert.match(register, /--plum:#175444/)
  assert.match(register, /<select name="category">/)
  assert.doesNotMatch(register, /Plate or VIN/)

  const input = {customerName: 'Sample Client', label: 'Dismissal intake', identifier: 'JL-001'}
  await h.command('asset.create', {...input, category: 'Unknown option'}, {status: 400})
  const created = await form('/app/actions', {command: 'asset.create', ...input, category: 'Wrongful dismissal'})
  assert.equal(created.status, 303)
  const matterPath = created.headers.get('location')
  assert.match(matterPath, /^\/app\/assets\//)
  const assetId = matterPath.split('/').at(-1)
  const other = await h.command('asset.create', {
    customerName: 'Other Client', label: 'Contract review', identifier: 'JL-002', category: 'Employment contracts',
  })
  const unclassified = await h.command('asset.create', {
    customerName: 'Unclassified Client', label: 'Unclassified inquiry', identifier: 'JL-003',
  })
  assert.equal(unclassified.category, undefined)

  const search = await (await h.request('/app/customers?q=wrongful%20DISMISSAL')).text()
  assert.match(search, /<th>Practice area<\/th>/)
  assert.match(search, /Dismissal intake/)
  assert.doesNotMatch(search, /Contract review/)
  const member = await h.person('lawyer@example.test')
  const memberSearch = await (await h.request('/app/customers?q=wrongful', {as: member.cookie})).text()
  assert.doesNotMatch(memberSearch, /Dismissal intake/)

  const detail = await (await h.request(matterPath)).text()
  assert.match(detail, /<dt>Practice area<\/dt><dd>Wrongful dismissal<\/dd>/)
  assert.match(detail, /Leave the end blank for a 45-minute booking/)
  const historyUrl = '/api/mallet/assets/' + assetId + '/history.csv'
  const history = await (await h.request(historyUrl)).text()
  assert.match(history.split('\r\n')[0], /"Practice area"$/)
  assert.match(history, /,"Wrongful dismissal"\r\n/)
  assert.equal((await h.request(historyUrl, {as: member.cookie})).status, 404)

  const state = await h.state()
  const booking = {
    command: 'job.book', assetId, version: '1', title: 'Initial consultation',
    technicianId: state.actor.id, bayId: 'Toronto consultation room', startAt: '2026-12-15T09:00:00-05:00', endAt: '',
  }
  const booked = await form('/app/actions', booking)
  assert.equal(booked.status, 303)
  const consultation = await (await h.request(booked.headers.get('location'))).text()
  assert.match(consultation, /Initial consultation · Juniper Legal/)
  assert.match(consultation, /Assigned lawyer/)
  assert.match(consultation, /<dt>Practice area at booking<\/dt><dd>Wrongful dismissal<\/dd>/)
  const saved = (await h.state()).records.job[0]
  assert.equal(saved.startAt, '2026-12-15T14:00:00.000Z')
  assert.equal(saved.endAt, '2026-12-15T14:45:00.000Z')

  const {command, ...overlap} = booking
  await h.command(command, {...overlap, assetId: other.id, version: other.version}, {status: 409})
  const conflict = await form('/app/actions', {...booking, assetId: other.id, version: other.version})
  assert.equal(conflict.status, 409)
  const conflictBody = await conflict.text()
  assert.match(conflictBody, /Same resource and assignee/)
  assert.match(conflictBody, /title=Initial\+consultation[^"#]*#book/)
  assert.match(conflictBody, /Return to Matter register/)
  const explicit = await h.command(command, {
    ...overlap, assetId: other.id, version: other.version,
    startAt: '2026-12-15T10:00:00-05:00', endAt: '2026-12-15T11:00:00-05:00',
  })
  assert.equal(explicit.endAt, '2026-12-15T16:00:00.000Z')

  const current = (await h.state()).records.asset.find(record => record.id === assetId)
  const updated = await h.command('asset.update', {...input, assetId, version: current.version})
  assert.equal(updated.category, 'Wrongful dismissal')
  const reclassified = await h.command('asset.update', {...input, assetId, version: updated.version, category: 'Workplace investigations'})
  const updatedHistory = await (await h.request(historyUrl)).text()
  const bookingEvent = updatedHistory.split('\r\n').find(row => row.includes('"job.book"'))
  assert.match(bookingEvent, /""category"":""Wrongful dismissal""/)
  assert.match(bookingEvent, /,"Workplace investigations"$/)

  const backup = await archive(h)
  await run(async destination => {
    // The destination retains its own owner, records and generic source profile.
    const sourceSession = await destination.request('/api/mallet/state', {as: h.owner})
    assert.equal(sourceSession.status, 401)
    assert.equal((await destination.request(historyUrl)).status, 404)
    assert.doesNotMatch(await (await destination.request('/', {as: ''})).text(), /Juniper Legal/)

    await restore(destination, backup)
    const restored = await destination.state()
    assert.deepEqual(restored.records.asset.find(record => record.id === assetId), reclassified)
    assert.deepEqual(restored.records.job.find(record => record.id === saved.id), saved)
    assert.notEqual(restored.actor.id, state.actor.id)
    const genericEdit = await destination.command('asset.update', {...input, assetId, version: reclassified.version})
    assert.equal(genericEdit.category, 'Workplace investigations')
  })
}, {plugins: [juniperEdition]}))

function companyProfile(readContent) {
  return {
    entry: 'tests/first-run-worker.ts',
    plugins: [{
      name: 'company-answers',
      setup(plugin) {
        plugin.onLoad({filter: /\/first-run\.json$/}, () => ({
          contents: JSON.stringify({content: readContent()}), loader: 'json',
        }))
      },
    }],
  }
}

test('company setup opens Mallet with an editable public profile and leaves booking capacity to staff', () => {
  let content = {
    name: 'Cascades Motor Works',
    about: 'Maintenance and diagnostics <by appointment>.',
    phone: '+1 503 555 0142',
    email: 'service@example.test',
    address: '84 Juniper Lane, Portland, OR',
    timeZone: 'America/Los_Angeles',
    offers: [{name: 'Brake inspection', minutes: 45, price: 120}],
    hours: {tue: ['08:00-12:00', '13:00-17:00'], sun: []},
    people: [{name: 'Private technician', email: 'tech@example.test'}],
  }
  return run(async h => {
    let db = await h.mf.getD1Database('DB')
    const profileAudit = async () => (await db.prepare("SELECT actor_id,action,value FROM oa_auth_audit WHERE action LIKE 'mallet:shop-profile.%' ORDER BY created_at").all()).results
    const home = await h.request('/', {as: ''})
    assert.equal(home.status, 200)
    const html = await home.text()
    assert.match(html, /Cascades Motor Works/)
    assert.match(html, /Maintenance and diagnostics &lt;by appointment&gt;/)
    assert.match(html, /href="tel:\+15035550142"/)
    assert.match(html, /href="mailto:service@example.test"/)
    assert.match(html, /08:00-12:00 and 13:00-17:00/)
    assert.match(html, /America\/Los_Angeles/)
    assert.match(html, /Sunday<\/dt><dd>Closed/)
    assert.match(html, /Brake inspection · 45 min/)
    assert.doesNotMatch(html, /Private technician|tech@example|owner@example|\$120/)
    const head = await h.request('/', {as: '', method: 'HEAD'})
    assert.equal(head.status, 200)
    assert.equal(await head.text(), '')
    const booking = await (await h.request('/book', {as: ''})).text()
    assert.match(booking, /href="tel:\+15035550142"/)
    assert.doesNotMatch(booking, /name="action" value="hold"/)
    assert.equal((await h.request('/app', {as: ''})).status, 303)
    const board = await h.request('/app')
    assert.equal(board.status, 200)
    assert.match(await board.text(), /Shop Board.*Shop profile/s)
    assert.match(await (await h.request('/app/bookings')).text(), /name="location"[^>]*value="84 Juniper Lane, Portland, OR"/)
    assert.equal(await db.prepare('SELECT count(*) AS count FROM oa_first_run').first('count'), 0)
    assert.equal(await db.prepare("SELECT count(*) AS count FROM mallet_records WHERE kind IN ('asset','job','bookingService','appointment')").first('count'), 0)
    assert.deepEqual(await profileAudit(), [{actor_id: 'installer', action: 'mallet:shop-profile.seeded', value: '{"revision":1}'}])

    const form = (cookie, origin, revision = '1') => h.mf.dispatchFetch(h.origin + '/app/shop-profile', {
      method: 'POST', redirect: 'manual', headers: {cookie, origin, 'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({name: 'Owner-edited shop', revision, offers: 'Wheel alignment | 30', tue: 'closed'}),
    })
    const member = await h.person('staff@example.test')
    assert.equal((await form('', h.origin)).status, 303)
    assert.equal((await form(member.cookie, h.origin)).status, 403)
    assert.equal((await form(h.owner, 'https://other.example')).status, 403)
    assert.equal((await form(h.owner, h.origin)).status, 303)
    assert.equal((await form(h.owner, h.origin)).status, 409)

    content = {...content, name: 'Changed setup answers'}
    await h.setClock(new Date().toISOString())
    db = await h.mf.getD1Database('DB')
    const after = await (await h.request('/', {as: ''})).text()
    assert.match(after, /Owner-edited shop/)
    assert.match(after, /Wheel alignment · 30 min/)
    assert.doesNotMatch(after, /Changed setup answers|service@example.test|Brake inspection/)
    assert.equal(await db.prepare('SELECT count(*) AS count FROM rer_first_run').first('count'), 2)
    assert.deepEqual((await profileAudit()).map(row => row.action), ['mallet:shop-profile.seeded', 'mallet:shop-profile.updated'])
  }, companyProfile(() => content))
})

test('a shop without first content passes deploy preflight and the owner can open the Shop Board', () => run(async h => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const manifest = JSON.parse(await readFile(new URL('../rer-setup.json', import.meta.url), 'utf8'))
  const unmetSetup = await seedDefaults(root, manifest, {APP_NAME: 'Cascades Motor Works'})
  assert.deepEqual(unmetSetup, [], 'deploy preflight accepts an existing shop without first content')

  const signIn = await h.request('/signin', {as: ''})
  assert.equal(signIn.status, 200)
  const returnTo = (await signIn.text()).match(/name="returnTo" value="([^"]+)"/)?.[1]
  assert.ok(returnTo)
  await h.api('/auth/magic-link', {email: 'owner@example.test', returnTo}, {as: '', status: 202})
  const link = h.messages.at(-1)?.text.match(/https?:\/\/[^\s<>]+\/auth\/confirm\?token=[^\s<>]+/)?.[0]
  assert.ok(link)
  const confirmed = await h.request('/auth/confirm', {
    as: '', method: 'POST', body: {token: new URL(link).searchParams.get('token')},
  })
  assert.equal(confirmed.status, 303)
  assert.equal(confirmed.headers.get('location'), '/app')
  const cookie = confirmed.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  assert.equal((await h.request('/app', {as: cookie})).status, 200)
  assert.equal((await h.request('/setup', {as: cookie})).status, 200)
}, companyProfile(() => ({name: 'Cascades Motor Works'}))))

test('publishing a company appointment uses local time and reserves capacity without a charge', () => run(async h => {
  const timeZone = 'America/Los_Angeles'
  const {records: before} = await h.state()
  const service = await bookingService(h, {name: 'Brake inspection', profileTimeZone: 'America/New_York'})
  assert.equal(service.timeZone, timeZone)
  const page = await (await h.request('/book', {as: ''})).text()
  assert.match(page, /America\/Los_Angeles/)
  assert.doesNotMatch(page, /49\.95/)
  const held = await bookingPost(h, '/book', holdFields(service))
  assert.equal(held.status, 303)
  const path = held.headers.get('location')
  assert.equal((await bookingPost(h, path, {action: 'confirm', version: 1})).status, 200)
  assert.equal((await bookingPost(h, path, {action: 'confirm', version: 1})).status, 409)
  const {records} = await h.state()
  assert.equal(records.appointment.length, 1)
  assert.equal(records.appointment[0].service.timeZone, timeZone)
  assert.equal(records.appointment[0].startAt, service.windows[0].startAt)
  assert.equal(records.appointment[0].status, 'confirmed')
  for (const kind of ['taxSettings', 'estimate', 'invoice', 'payment']) assert.deepEqual(records[kind], before[kind])
  assert.equal(records.taxSettings[0].currency, 'USD')
  assert.equal(records.taxSettings[0].ratePercent, null)
  assert.equal(h.messages.filter(message => message.subject === 'Your confirmed appointment').length, 1)

  await h.command('promise.timeZone', {timeZone: 'America/Denver', settingsVersion: 0, reason: 'Owner decision'})
  assert.equal((await bookingService(h)).timeZone, 'America/Denver')
  assert.equal((await h.state()).records.appointment[0].service.timeZone, timeZone)

  const backup = await archive(h)
  for (const table of ['mallet_shop_profile', 'rer_first_run', 'oa_auth_audit']) {
    assert.ok(backup[0].excludedTables.includes(table))
    assert.ok(!backup[0].tables.some(item => item.name === table))
  }
  const source = (await h.state()).records
  await run(async destination => {
    await restore(destination, backup)
    const recovered = (await destination.state()).records
    assert.deepEqual(recovered.bookingService, source.bookingService)
    assert.deepEqual(recovered.appointment, source.appointment)
    const home = await (await destination.request('/', {as: ''})).text()
    assert.match(home, /Destination Workshop/)
    assert.doesNotMatch(home, /Cascades Motor Works/)
    assert.equal((await destination.request('/api/mallet/state', {as: h.owner})).status, 401)
    assert.equal((await destination.request(path, {as: ''})).status, 404)
    assert.equal(destination.messages.length, 0)
  }, companyProfile(() => ({name: 'Destination Workshop'})))
}, companyProfile(() => ({
  name: 'Cascades Motor Works', timeZone: 'America/Los_Angeles', currency: 'CAD',
  offers: [{name: 'Brake inspection', minutes: 45, price: 49.95}],
}))))

test('saving the displayed profile preserves literal service names and multiline addresses', () => run(async h => {
  const db = await h.mf.getD1Database('DB')
  const saved = async () => JSON.parse(await db.prepare('SELECT value FROM mallet_shop_profile').first('value'))
  const before = await saved()
  const form = await (await h.request('/app/shop-profile')).text()
  const offers = form.match(/<textarea name="offers"[^>]*>([\s\S]*?)<\/textarea>/)?.[1]
  const address = form.match(/<textarea name="address"[^>]*>([\s\S]*?)<\/textarea>/)?.[1]
  assert.ok(offers)
  // HTML's single-line text input strips line breaks when it initializes its value.
  const browserAddress = address ?? form.match(/<input name="address"[^>]*value="([^"]*)"/)?.[1].replace(/[\r\n]/g, '')
  const decode = value => value.replaceAll('&quot;', '"').replaceAll('&amp;', '&')
  const response = await bookingPost(h, '/app/shop-profile', {
    revision: '1', name: before.name, about: 'Updated introduction',
    address: decode(browserAddress).replaceAll('\n', '\r\n'), offers: decode(offers),
  }, {cookie: h.owner})
  assert.equal(response.status, 303)
  assert.deepEqual(await saved(), {...before, about: 'Updated introduction'})
}, companyProfile(() => ({
  name: 'Cascades Motor Works', address: '84 Juniper Lane\nPortland, OR',
  offers: [{name: 'Electrical | 45'}, {name: 'Diagnosis\nand report', minutes: 30}],
}))))

test('a public phone outside supported dial syntax never links to a truncated number', () => run(async h => {
  for (const path of ['/', '/book']) {
    const response = await h.request(path, {as: ''})
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.match(body, /1-800-MALLET/)
    assert.doesNotMatch(body, /href="tel:/)
  }
}, companyProfile(() => ({name: 'Cascades Motor Works', phone: '1-800-MALLET'}))))

test('company hours accepted by RER do not prevent Mallet from opening', () => {
  const hour = minute => '08:' + String(minute).padStart(2, '0')
  const hours = Array.from({length: 25}, (_, i) => hour(i * 2) + '-' + hour(i * 2 + 1))
  return run(async h => {
    const db = await h.mf.getD1Database('DB')
    const profile = JSON.parse(await db.prepare('SELECT value FROM mallet_shop_profile').first('value'))
    assert.deepEqual(profile.hours, {mon: hours, tue: ['08:00-17:00'], sat: [], sun: []})
    assert.equal((await h.request('/', {as: ''})).status, 200)
  }, companyProfile(() => ({name: 'Cascades Motor Works', hours: {mon: hours, tue: '08:00-17:00', sat: 'closed', sun: null}})))
})
