import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type ImportMapping, type SourceBundle, type SourceRecord } from '../../modules/import-kit/src/d1/index.ts'
import { csvRows } from './tekmetric-csv.ts'
import { snapshotLimits } from './snapshots.ts'
import { tekmetric } from './sources.ts'
import { reject, type TekmetricInput } from './types.ts'

const artifactName = 'tekmetric-customers.csv'
const sourceActor = { id: 'tekmetric-import', name: 'Tekmetric import', role: 'system' }
const nameHeaders = ['company', 'company name', 'business name', 'business', 'name', 'full name', 'first name', 'last name', 'firstname', 'lastname']
export const tekmetricRowLimit = 500

export function tekmetricSource(input: TekmetricInput) {
  const { csvBase64 } = input
  if (typeof csvBase64 !== 'string' || !csvBase64)
    reject('IMPORT_CSV_FILE', 'Choose a Tekmetric Customers CSV.', 400)
  if (csvBase64.length > Math.ceil(snapshotLimits.bytes / 3) * 4)
    reject('IMPORT_LIMIT', 'The Tekmetric CSV must be at most 128 KiB.', 400)
  const bytes = Buffer.from(csvBase64, 'base64')
  if (bytes.toString('base64') !== csvBase64) reject('IMPORT_CSV_FILE', 'Supply a valid base64-encoded CSV file.', 400)
  if (bytes.length > snapshotLimits.bytes) reject('IMPORT_LIMIT', 'The Tekmetric CSV must be at most 128 KiB.', 400)
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { return reject('IMPORT_CSV_ENCODING', 'The Tekmetric CSV must use UTF-8 encoding.', 400) }
  const [header, ...rows] = csvRows(text)
  if (!header || !rows.length) reject('IMPORT_EMPTY', 'Supply a Tekmetric CSV with a header and at least one customer.', 400)
  if (rows.length > tekmetricRowLimit)
    reject('IMPORT_LIMIT', `This importer accepts at most ${tekmetricRowLimit} customer rows per review.`, 400)

  // Tekmetric publishes a lowercase template. Exports may capitalize headings
  // or prefix contact fields with "Customer".
  const keys = header.cells.map(cell => cell.trim().toLowerCase().replace(/\s+/g, ' '))
  if (keys.some(key => !key) || new Set(keys).size !== keys.length)
    reject('IMPORT_CSV_HEADERS', 'The CSV header has an empty or repeated column name.', 400)
  const columns = new Set(keys.map(key => key.replace(/^customer /, '')))
  if (!nameHeaders.some(name => columns.has(name)) || ![...columns].some(key => /^(?:(?:primary )?e-?mail(?: address)?|(?:primary )?phone(?: number)?)$/.test(key)))
    reject('IMPORT_CSV_HEADERS', 'Use the CSV from Tekmetric Customers > Download CSV. The header needs a name and a phone or email column.', 400)

  const artifact = { name: artifactName, size: bytes.length, sha256: sha256(bytes), original: { status: 'available' as const, base64: csvBase64 } }
  const records: SourceRecord[] = [], diagnostics: SourceBundle['diagnostics'] = []
  const byId = new Map<string, { hash: string; line: number }>()
  const results = new Map<string, ReturnType<ImportMapping['map']>>()
  const unmapped = new Set<string>()
  const reviewNotes: SourceBundle['diagnostics'] = []

  for (const { line, cells } of rows) {
    if (cells.length !== keys.length)
      reject('IMPORT_CSV_COLUMNS', `CSV line ${line} has ${cells.length} columns. Expected ${keys.length}.`, 400)
    if (cells.every(cell => !cell.trim())) {
      diagnostics.push({ severity: 'warning', code: 'BLANK_ROW', message: `CSV line ${line} is blank and was skipped.` })
      continue
    }
    const payload = Object.fromEntries(keys.map((key, i) => [key, cells[i]]))
    const serialized = canonicalJson(payload)
    if (Buffer.byteLength(serialized) > snapshotLimits.recordBytes)
      reject('IMPORT_LIMIT', `CSV line ${line} exceeds the 16 KiB row limit.`, 400)
    const hash = sha256(serialized)
    const used = new Set<string>()
    const alternate = new Set<string>()
    const read = (...names: string[]) => {
      const matches = names.flatMap(name => [name, `customer ${name}`]).filter(name => Object.hasOwn(payload, name))
      matches.forEach(name => used.add(name))
      const selected = matches.find(name => payload[name].trim())
      if (selected === undefined) return ''
      const value = payload[selected].trim()
      for (const name of matches) if (payload[name].trim() && payload[name].trim() !== value) alternate.add(name)
      return value
    }
    const explicitId = read('id')
    if (explicitId.length > 100 || /[\u0000-\u001f]/.test(explicitId))
      reject('IMPORT_CSV_ID', `CSV line ${line} has an invalid customer ID.`, 400)
    const sourceId = explicitId ? `id:${explicitId}` : `row:${hash}`
    const previous = byId.get(sourceId)
    if (previous) {
      if (previous.hash !== hash)
        reject('IMPORT_CSV_DUPLICATE', `CSV lines ${previous.line} and ${line} disagree for the same customer ID.`, 400)
      diagnostics.push({ severity: 'warning', code: 'DUPLICATE_CUSTOMER', message: `CSV line ${line} repeats line ${previous.line}. It will be imported once.` })
      continue
    }
    byId.set(sourceId, { hash, line })

    const company = read('company', 'company name', 'business name', 'business')
    const person = [read('first name', 'firstname'), read('last name', 'lastname')].filter(Boolean).join(' ') || read('full name', 'name')
    const type = read('type').toLowerCase()
    const name = company || person
    const email = read('email', 'e-mail', 'email address', 'primary email', 'primary email address')
    const phone = read('phone', 'phone number', 'primary phone', 'primary phone number')
    const notes = read('notes')
    const location = { artifact: artifactName, row: line }
    const kind = type === 'fleet' ? 'fleet' : company || type === 'business' ? 'business' : 'person'
    const base = { namespace: tekmetric.namespace, sourceId, artifactHash: artifact.sha256, location }
    const account = { ...base, kind: 'customer', payload, payloadHash: hash }
    if (type && type !== kind) for (const key of ['type', 'customer type']) if (payload[key]?.trim()) alternate.add(key)
    if (alternate.size) reviewNotes.push({
      severity: 'warning', code: 'ALTERNATE_COLUMNS', location,
      message: `CSV line ${line} has alternate values preserved only in the source: ${[...alternate].sort().join(', ')}.`,
    })

    if (!name || name.length > 200 || person.length > 200 || /[\u0000-\u001f]/.test(name + person)) {
      records.push(account)
      results.set(`customer:${sourceId}`, { effects: [], rejection: `CSV line ${line} needs a customer or company name of at most 200 characters.` })
      continue
    }
    if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      || phone.length > 100 || /[\u0000-\u001f]/.test(phone) || notes.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(notes)) {
      records.push(account)
      results.set(`customer:${sourceId}`, { effects: [], rejection: `CSV line ${line} has an invalid email, phone or notes field.` })
      continue
    }

    keys.filter(key => !used.has(key) && payload[key].trim()).forEach(key => unmapped.add(key))
    const contact = { name: person || name, email, phone }
    const effects = customerEffects(tekmetric.namespace, sourceId, { name, kind, notes }, contact)
    records.push({ ...base, kind: 'customer-contact', payload: contact, payloadHash: sha256(canonicalJson(contact)) }, account)
    results.set(`customer-contact:${sourceId}`, { effects: [effects[0]] })
    results.set(`customer:${sourceId}`, { effects: [effects[1]] })
  }

  if (!records.length) reject('IMPORT_EMPTY', 'The Tekmetric CSV contains no customer rows.', 400)
  if (unmapped.size) diagnostics.push({
    severity: 'warning', code: 'UNMAPPED_COLUMNS',
    message: `Retained in the CSV and source rows only: ${[...unmapped].sort().join(', ')}.`,
  })
  return {
    source: { records, artifacts: [artifact], diagnostics } satisfies SourceBundle,
    mapping: { version: tekmetric.mappingVersion, map: record => results.get(`${record.kind}:${record.sourceId}`)! } satisfies ImportMapping,
    reviewNotes,
  }
}


export function customerTargetIds(namespace: string, sourceId: string) {
  const suffix = sha256(canonicalJson([namespace, sourceId])).slice(0, 32)
  return { contactId: `tm-contact-${suffix}`, accountId: `tm-account-${suffix}` }
}

export function customerEffects(namespace: string, sourceId: string, account: { name: string; kind: string; notes: string },
  contact: { name: string; email: string; phone: string }, at: string | null = null) {
  const { contactId, accountId } = customerTargetIds(namespace, sourceId)
  const fields = { version: 1, by: sourceActor, at, history: [] }
  return [
    { targetKind: 'contact', targetId: contactId, value: { ...fields, id: contactId, ...contact, communication: 'none', notes: '' } },
    { targetKind: 'customerAccount', targetId: accountId,
      value: { ...fields, id: accountId, ...account, contactIds: [contactId], payerId: contactId,
        billingContactId: contactId, driverId: null, authorizerId: null, taxStatus: 'unknown', payerRevision: 1, mergedInto: null } },
  ]
}
