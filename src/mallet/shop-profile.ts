import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Authority } from './auth'

export const weekdays = [
  ['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'],
  ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday'],
] as const

type Day = typeof weekdays[number][0]
type Offer = { name: string; minutes?: number }
type ShopProfile = {
  name: string
  about: string
  phone: string
  email: string
  address: string
  website: string
  timeZone: string
  offers: Offer[]
  hours: Partial<Record<Day, string[]>>
}
export type SavedShopProfile = ShopProfile & { revision: number }

export class ShopProfileError extends Error {}

function text(value: unknown, label: string, limit: number): string {
  if (value === undefined || value === '') return ''
  if (typeof value !== 'string' || value.trim().length > limit) {
    throw new ShopProfileError(`${label} must be text of at most ${limit} characters.`)
  }
  return value.trim().replace(/\r\n?/g, '\n')
}

function shopProfile(input: FirstRunContent): ShopProfile {
  const name = text(input.name, 'Shop name', 120)
  if (!name) throw new ShopProfileError('Enter the shop name.')
  const email = text(input.email, 'Public email', 254)
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ShopProfileError('Enter a valid public email address.')
  const website = text(input.website, 'Website', 300)
  if (website) {
    const url = URL.parse(website)
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw new ShopProfileError('Enter a public website address starting with https:// or http://.')
    }
  }
  const timeZone = text(input.timeZone, 'Time zone', 100)
  if (timeZone) {
    try { new Intl.DateTimeFormat('en', { timeZone }) }
    catch { throw new ShopProfileError('Enter an IANA time zone such as America/Los_Angeles.') }
  }
  const offers = input.offers ?? []
  if (!Array.isArray(offers) || offers.length > 50) throw new ShopProfileError('Enter up to 50 services.')
  const hours: ShopProfile['hours'] = {}
  if (input.hours && typeof input.hours === 'object') {
    for (const [day, label] of weekdays) {
      // rer setup's company writes a day as "08:00-17:00", a list of ranges, or null/"closed".
      const given: unknown = (input.hours as Record<string, unknown>)[day]
      if (given === undefined) continue
      const ranges: unknown = given === null || given === 'closed' ? [] : typeof given === 'string' ? [given] : given
      if (!Array.isArray(ranges) || ranges.some(range =>
        typeof range !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-4]):[0-5]\d$/.test(range) ||
        range.slice(0, 5) >= range.slice(6))) {
        throw new ShopProfileError(`Enter ${label} hours as 08:00-17:00 or closed.`)
      }
      hours[day] = ranges
    }
  }

  return {
    name, email, website, timeZone, hours,
    about: text(input.about, 'Introduction', 500),
    phone: text(input.phone, 'Public phone', 40),
    address: text(input.address, 'Address', 300),
    offers: offers.map(offer => {
      const name = text(offer?.name, 'Service name', 160)
      const minutes = offer?.minutes
      if (!name) throw new ShopProfileError('Enter a name for each service.')
      if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440)) {
        throw new ShopProfileError('Enter service durations in whole minutes from 5 to 1440.')
      }
      return { name, ...(minutes === undefined ? {} : { minutes }) }
    }),
  }
}

export async function readShopProfile(db: D1Database): Promise<SavedShopProfile | null> {
  const row = await db.prepare('SELECT revision, value FROM mallet_shop_profile WHERE singleton=1').first<{ revision: number; value: string }>()
  return row && { ...JSON.parse(row.value), revision: row.revision }
}

function auditChange(db: D1Database, changeId: string, actorId: string, action: string) {
  return db.prepare(`INSERT INTO oa_auth_audit(id,actor_id,action,value,created_at)
    SELECT ?,?,?,json_object('revision',revision),? FROM mallet_shop_profile WHERE change_id=?`)
    .bind(changeId, actorId, action, Date.now(), changeId)
}

export async function applyShopProfile({ DB }: { DB: D1Database }, content: FirstRunContent): Promise<void> {
  if (await readShopProfile(DB)) return
  const profile = shopProfile(content)
  const changeId = crypto.randomUUID()
  await DB.batch([
    DB.prepare('INSERT INTO mallet_shop_profile VALUES(1,1,?,?) ON CONFLICT(singleton) DO NOTHING')
      .bind(JSON.stringify(profile), changeId),
    auditChange(DB, changeId, 'installer', 'mallet:shop-profile.seeded'),
  ])
}

const serviceWithDuration = /^(.*)\s+\|\s+(\d+)$/
const quotedService = /^("(?:[^"\\]|\\.)*")(?:\s+\|\s+(\d+))?$/

export function formatShopOffers(offers: Offer[]): string {
  return offers.map(({ name, minutes }) => {
    const label = name.startsWith('"') || /[\r\n]/.test(name) || (minutes === undefined && serviceWithDuration.test(name))
      ? JSON.stringify(name)
      : name
    return minutes === undefined ? label : `${label} | ${minutes}`
  }).join('\n')
}

function parseOffer(line: string): Offer {
  const quoted = quotedService.exec(line)
  const timed = quoted ?? serviceWithDuration.exec(line)
  if (!timed) return { name: line }
  let name = timed[1]!.trim()
  if (quoted) {
    try { name = JSON.parse(name) }
    catch { throw new ShopProfileError('Check the quotation marks in the service name.') }
  }
  return { name, ...(timed[2] === undefined ? {} : { minutes: Number(timed[2]) }) }
}

export async function saveShopProfile(db: D1Database, actorId: string, authority: Authority, form: FormData): Promise<boolean> {
  const revision = Number(form.get('revision'))
  if (!Number.isSafeInteger(revision) || revision < 1) throw new ShopProfileError('Refresh the shop profile before saving.')
  const hours = Object.fromEntries(weekdays.flatMap(([day]) => {
    const value = String(form.get(day) ?? '').trim().toLowerCase()
    return value ? [[day, value === 'closed' ? [] : value.split(',').map(range => range.trim())]] : []
  }))
  const offers = String(form.get('offers') ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(parseOffer)
  const input = Object.fromEntries(['name', 'about', 'phone', 'email', 'address', 'website', 'timeZone'].map(key => [key, form.get(key) ?? '']))
  const profile = shopProfile({ ...input, hours, offers })
  const changeId = crypto.randomUUID()
  const [result] = await db.batch([
    db.prepare(`UPDATE mallet_shop_profile SET value=?,revision=revision+1,change_id=?
      WHERE singleton=1 AND revision=? AND (${authority.sql})`).bind(JSON.stringify(profile), changeId, revision, ...authority.params),
    auditChange(db, changeId, actorId, 'mallet:shop-profile.updated'),
  ])
  return result.meta.changes === 1
}
