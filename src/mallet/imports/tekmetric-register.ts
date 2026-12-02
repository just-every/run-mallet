import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type ImportMapping, type SourceBundle, type SourceRecord } from '../../modules/import-kit/src/d1/index.ts'
import { targetIdentity } from '../../modules/import-kit/src/d1/erasure-index'
import { normalizedVin } from '../asset-types'
import { tekmetricCustomers, tekmetricVehicles } from './sources'
import { customerEffects, customerTargetIds } from './tekmetric'
import { cleanText, dateTime, emailAddress, issue, numericId, record, sourceId, string, type Issue, type MappedRow, type Page } from './tekmetric-page'
import { missingCreatedAt, snapshotLimits } from './snapshots'

export const tekmetricVehicleId = (shop: number, id: number) => `tm-vehicle-${shop}-${id}`
export const tekmetricAccountId = (shop: number, id: number) => customerTargetIds(tekmetricCustomers.namespace, sourceId(shop, id)).accountId

type Result = ReturnType<ImportMapping['map']>
type Account = { id: string; name: string; email: string }
const savedFields = new Set(['id','shopId','deletedDate'])
const notesIssue = (row: MappedRow, mapped: string[]) => {
  const fields = Object.keys(row.payload).filter(key => !mapped.includes(key) && !savedFields.has(key) && row.payload[key] != null && row.payload[key] !== '')
  return fields.length ? issue(row, 'fields_retained_in_original', fields.sort()) : null
}

function customer(row: MappedRow, shop: number): { result?: Result; failure?: string; note?: Issue | null } {
  const p = row.payload
  const name = [string(p.firstName), string(p.lastName)].filter(Boolean).join(' ')
  const otherName = [string(p.contactFirstName), string(p.contactLastName)].filter(Boolean).join(' ')
  const email = string(p.email)
  const phones = Array.isArray(p.phone) ? p.phone.filter(record) : []
  const phone = string((phones.find(p => p.primary === true) ?? phones[0])?.number)
  const notes = string(p.notes)
  const business = p.customerTypeId === 2 || (record(p.customerType) && (p.customerType.id === 2 || p.customerType.code === 'BUSINESS'))
  const kind = business ? 'business' : 'person'
  if (!name.trim() || !cleanText(name, 200) || !cleanText(otherName, 200)) return { failure: 'invalid_customer_name' }
  if ((p.email != null && (typeof p.email !== 'string' || (email !== '' && !emailAddress(email)))) ||
      !cleanText(phone, 100) || (p.notes != null && typeof p.notes !== 'string') ||
      notes.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(notes)) return { failure: 'invalid_contact_or_notes' }
  const phoneFullyMapped = Array.isArray(p.phone) && p.phone.length === 1 && phones.length === 1 &&
    typeof phones[0].number === 'string' && Object.keys(phones[0]).length === 1
  const note = notesIssue(row, ['firstName','lastName','email','notes','customerType','customerTypeId',
    'contactFirstName','contactLastName', ...(phoneFullyMapped ? ['phone'] : [])])
  const [person, account] = customerEffects(tekmetricCustomers.namespace, sourceId(shop, row.id),
    { name, kind, notes }, { name: otherName || name, email, phone }, dateTime(p.createdDate))
  return { result: { effects: [person, { ...account,
    value: { ...account.value, tekmetricShopId: shop, tekmetricCustomerId: row.id } }] }, note }
}

function vehicle(row: MappedRow, shop: number, accounts: Map<string, Account>, occupied: Map<string, string>) {
  const p = row.payload
  const id = tekmetricVehicleId(shop, row.id)
  const account = numericId(p.customerId) ? accounts.get(tekmetricAccountId(shop, p.customerId)) : undefined
  if (!account) return { failure: 'customer_account_missing' }
  const vin = normalizedVin(p.vin)
  if (p.vin && !vin) return { failure: 'invalid_vin' }
  const identifier = vin ?? (string(p.licensePlate).trim() || string(p.unitNumber).trim())
  if (!identifier || !cleanText(identifier, 100)) return { failure: 'vehicle_identifier_missing_or_invalid' }
  const keys = {year: numericId(p.year) ? String(p.year) : '', make: string(p.make), model: string(p.model),
    trim: string(p.subModel), engine: string(p.engine), drivetrain: string(p.driveType)}
  const label = [keys.year, keys.make, keys.model, keys.trim].filter(Boolean).join(' ')
  if (!label.trim() || !cleanText(label, 200) || Object.values(keys).some(v => !cleanText(v, 200))) return { failure: 'invalid_vehicle_fields' }
  const createdAt = dateTime(p.createdDate)
  if (p.createdDate != null && !createdAt) return { failure: 'invalid_vehicle_date' }
  if (occupied.has(identifier.toLowerCase()) && occupied.get(identifier.toLowerCase()) !== id) return { failure: 'vehicle_identifier_in_use' }
  occupied.set(identifier.toLowerCase(), id)
  const value = { id, version: 1, label, identifier, assetType: 'vehicle',
    specifications: Object.fromEntries(Object.entries(keys).filter(([, v]) => v !== '')),
    customerAccountId: account.id, customerName: account.name, customerEmail: account.email,
    customerOwnershipVersion: 1, visits: [], createdAt: createdAt ?? missingCreatedAt }
  return { result: { effects: [{ targetKind: 'asset', targetId: id, value }] }, note: notesIssue(row,
    ['customerId','vin','year','make','model','subModel','engine','driveType','createdDate',
      ...(vin ? [] : p.licensePlate ? ['licensePlate'] : ['unitNumber'])]) }
}

export async function registerSource(db: Pick<D1Database, 'batch' | 'prepare'>, page: Page) {
  const isCustomer = page.kind === 'customers'
  const binding = isCustomer ? tekmetricCustomers : tekmetricVehicles
  const accounts = new Map<string, Account>(), occupied = new Map<string, string>()
  if (!isCustomer) {
    const ids = page.rows.flatMap(({ payload }) => numericId(payload.customerId) ? [tekmetricAccountId(page.shopId, payload.customerId)] : [])
    const identifiers = page.rows.map(({ payload: p }) => (normalizedVin(p.vin) || string(p.licensePlate).trim() || string(p.unitNumber).trim()).toLowerCase())
    const [owners, existing] = await db.batch([
      db.prepare(`SELECT a.id, json_extract(a.value,'$.name') AS name, json_extract(c.value,'$.email') AS email
        FROM mallet_records a JOIN mallet_records c ON c.kind='contact' AND c.id=json_extract(a.value,'$.billingContactId')
        WHERE a.kind='customerAccount' AND json_extract(a.value,'$.mergedInto') IS NULL
        AND json_extract(a.value,'$.privacyErasedAt') IS NULL AND json_extract(c.value,'$.privacyErasedAt') IS NULL
        AND a.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)),
      db.prepare(`SELECT id,lower(trim(json_extract(value,'$.identifier'))) AS identifier FROM mallet_records WHERE kind='asset'
        AND lower(trim(json_extract(value,'$.identifier'))) IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(identifiers)),
    ])
    for (const account of owners.results as Account[]) accounts.set(account.id, account)
    for (const row of existing.results as {id: string; identifier: string}[]) occupied.set(row.identifier, row.id)
  }

  const records: SourceRecord[] = [], results = new Map<string, Result>(), rejected: Issue[] = [], notes: Issue[] = []
  for (const row of page.rows) {
    if (row.payload.deletedDate != null) { rejected.push(issue(row, 'deleted_in_source')); continue }
    const payload = row.payload, canonical = canonicalJson(payload)
    if (Buffer.byteLength(canonical) > snapshotLimits.recordBytes) {
      rejected.push(issue(row, 'source_row_exceeds_limit')); continue
    }
    const mapped = isCustomer ? customer(row, page.shopId) : vehicle(row, page.shopId, accounts, occupied)
    if (!mapped.result) { rejected.push(issue(row, mapped.failure!)); continue }
    const id = sourceId(page.shopId, row.id)
    const base = { namespace: binding.namespace, sourceId: id, artifactHash: page.artifact.sha256,
      location: { artifact: page.artifact.name, pointer: `/content/${row.row - 1}`, row: row.row } }
    // Each native profile has its own custody identity so it can be erased independently.
    for (const effect of mapped.result.effects) {
      const contact = effect.targetKind === 'contact'
      const kind = contact ? 'customer-contact' : page.kind
      records.push({ ...base, kind, payload: contact ? effect.value : payload,
        payloadHash: contact ? sha256(canonicalJson(effect.value)) : sha256(canonical) })
      results.set(kind + ':' + id, { effects: [effect] })
    }
    if (mapped.note) notes.push(mapped.note)
  }
  return { binding, rejected, notes, source: { records, artifacts: [page.artifact], diagnostics: [] } satisfies SourceBundle,
    mapping: { version: binding.mappingVersion, map: row => results.get(row.kind + ':' + row.sourceId)! } satisfies ImportMapping }
}

// Apply this fence to job creation as well as preview. Exact file bytes include rejected rows.
export function registerCustody(page: Page) {
  const accounts = new Set<string>(), assets = new Set<string>()
  for (const row of page.sourceRows) {
    const customer = page.kind === 'customers' ? row.id : row.customerId
    if (numericId(customer)) accounts.add(tekmetricAccountId(page.shopId, customer))
    if (page.kind === 'vehicles' && numericId(row.id)) assets.add(tekmetricVehicleId(page.shopId, row.id))
  }
  const tombstones = [
    ...Array.from(accounts, id => targetIdentity(tekmetricCustomers.destination, 'customerAccount', id)),
    ...Array.from(assets, id => targetIdentity(tekmetricVehicles.destination, 'asset', id)),
  ]
  return { sql: `NOT EXISTS(SELECT 1 FROM ik_d1_erased_targets WHERE identity IN (SELECT value FROM json_each(?)))
    AND NOT EXISTS(SELECT 1 FROM mallet_records WHERE json_extract(value,'$.privacyErasedAt') IS NOT NULL
      AND ((kind='customerAccount' AND id IN (SELECT value FROM json_each(?))) OR
           (kind='asset' AND id IN (SELECT value FROM json_each(?)))))`,
    params: [JSON.stringify(tombstones), JSON.stringify([...accounts]), JSON.stringify([...assets])] }
}
