import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type ImportMapping, type ImportPlan, type SourceBundle } from '../../modules/import-kit/src/d1/index.ts'
import { assertNoCredentials, sourceIdentity } from '../../modules/import-kit/src/provenance/identity.ts'
import { destination } from './context.ts'
import { missingCreatedAt } from './snapshots.ts'
import { reject, type SourceLink } from './types.ts'

export const mitchellFormat = 'mitchell1-followup-csv'
export const mitchellName = 'Mitchell 1 Manager SE Followup.csv'
export const mitchellBinding = { namespace: 'mitchell1:manager-se-followup', mappingVersion: 'mitchell1-followup-v1' }
export const mitchellLimits = { bytes: 128 * 1024, rows: 100 } as const
const artifactName = 'Followup.csv'
const requiredHeaders = ['FirstName', 'LastName', 'Company', 'EmailAddress', 'CustId', 'VehicleId', 'Year', 'Make', 'Model', 'License', 'UnitNo']

// A quoted field can contain commas, doubled quotes and physical line breaks.
// Match at the current offset so malformed quoting cannot silently shift columns.
function* csvRecords(text: string) {
  const field = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n|$)/y
  for (let offset = 0, row = 1; offset < text.length; row++) {
    const cells: string[] = []
    for (;;) {
      field.lastIndex = offset
      const match = field.exec(text)
      if (!match) reject('IMPORT_CSV', `CSV record ${row} has malformed quoting.`, 400)
      offset = field.lastIndex
      cells.push(match[1].startsWith('"') ? match[1].slice(1, -1).replaceAll('""', '"') : match[1])
      if (cells.length > 128) reject('IMPORT_CSV', `CSV record ${row} has too many columns.`, 400)
      if (match[2] !== ',') break
    }
    if (cells.some(cell => cell.trim())) yield { row, cells }
  }
}

function csvText(bytes: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** Include custody-only rows when identifying originals affected by personal erasure. */
export function followupContainsCustomer(bytes: Uint8Array, name: string, customerIds: ReadonlySet<string>) {
  if (name !== artifactName) return false
  const rows = csvRecords(csvText(bytes))
  const customerColumn = rows.next().value?.cells.findIndex(cell => cell.trim() === 'CustId') ?? -1
  if (customerColumn < 0) return false
  for (const { cells } of rows) {
    if (customerIds.has(cells[customerColumn]?.trim())) return true
  }
  return false
}

function validText(value: string, max: number) {
  return value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value)
}

export function mitchellSource(base64: unknown): { source: SourceBundle; mapping: ImportMapping } {
  if (typeof base64 !== 'string' || !base64 || base64.length > 4 * Math.ceil(mitchellLimits.bytes / 3))
    reject('IMPORT_CSV_SIZE', 'Choose a Followup.csv file up to 128 KiB.', 400)
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.toString('base64') !== base64 || bytes.length > mitchellLimits.bytes)
    reject('IMPORT_CSV_SIZE', 'Supply the original Followup.csv bytes as base64, up to 128 KiB.', 400)
  const text = csvText(bytes)
  if (text.includes('\0')) reject('IMPORT_CSV', 'Use the comma-separated Followup.csv export.', 400)
  const rows = csvRecords(text)
  const headers = rows.next().value?.cells.map(cell => cell.trim())
  if (!headers || new Set(headers).size !== headers.length || requiredHeaders.some(header => !headers.includes(header)))
    reject('IMPORT_CSV_HEADERS', 'Use the Manager SE Followup.csv export from MM – Create Data Export File, with its original column headings.', 400)

  const { namespace, mappingVersion } = mitchellBinding
  const artifactHash = sha256(bytes)
  const source: SourceBundle = {
    records: [],
    artifacts: [{ name: artifactName, sha256: artifactHash, size: bytes.length, original: { status: 'available', base64 } }],
    diagnostics: [{ severity: 'warning', code: 'FOLLOWUP_REGISTER_ONLY', message: 'Only vehicle details and the customer name and email become workshop records. Other columns, including service dates and balances, remain in source custody.' }],
  }
  const vehicles = new Map<string, { payloadHash: string; row: number }>()
  const identifiers = new Map<string, number>()
  const effects = new Map<string, ReturnType<ImportMapping['map']>>()
  let count = 0
  for (const { row, cells } of rows) {
    if (++count > mitchellLimits.rows) reject('IMPORT_CSV_LIMIT', 'Use a Followup.csv export with up to 100 data rows per review.', 400)
    if (cells.length !== headers.length) reject('IMPORT_CSV', `CSV record ${row} has ${cells.length} columns. Expected ${headers.length}.`, 400)
    const payload = Object.fromEntries(headers.map((header, index) => [header, cells[index]]))
    // Validate even skipped rows because they remain in the uploaded original.
    assertNoCredentials(payload)
    const location = { artifact: artifactName, row }
    const warn = (code: string, message: string) =>
      source.diagnostics.push({ severity: 'warning', code, message: `CSV record ${row}: ${message}`, location })
    const vehicleId = payload.VehicleId.trim(), customerId = payload.CustId.trim()
    const label = [payload.Year, payload.Make, payload.Model].map(value => value.trim()).filter(Boolean).join(' ')
    const customerName = payload.Company.trim() || [payload.FirstName.trim(), payload.LastName.trim()].filter(Boolean).join(' ')
    const identifier = payload.License.trim() || payload.UnitNo.trim()
    if (!/^[1-9]\d{0,19}$/.test(vehicleId) || !/^[1-9]\d{0,19}$/.test(customerId)
        || !validText(customerName, 200) || !validText(label, 200) || !validText(identifier, 100)) {
      warn('FOLLOWUP_ROW_SKIPPED', 'Skipped. A vehicle ID, customer ID, customer name, vehicle description, and plate or unit number are required.')
      continue
    }

    const payloadHash = sha256(canonicalJson(payload))
    const prior = vehicles.get(vehicleId)
    if (prior && prior.payloadHash !== payloadHash)
      reject('IMPORT_DUPLICATE_ID', `CSV records ${prior.row} and ${row} disagree for the same VehicleId.`, 400)
    if (!prior) {
      const key = identifier.toLowerCase(), other = identifiers.get(key)
      if (other !== undefined) reject('IMPORT_DUPLICATE_IDENTIFIER', `CSV records ${other} and ${row} use the same plate or unit number.`, 400)
      identifiers.set(key, row)
      vehicles.set(vehicleId, { payloadHash, row })
      let customerEmail = payload.EmailAddress.trim()
      if (customerEmail && (!validText(customerEmail, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail))) {
        warn('FOLLOWUP_EMAIL_SKIPPED', 'Imported without an email because EmailAddress is invalid.')
        customerEmail = ''
      }
      const id = `m1-${sha256(canonicalJson([namespace, vehicleId])).slice(0, 32)}`
      effects.set(vehicleId, { effects: [{ targetKind: 'asset', targetId: id, value: {
        id, version: 1, assetType: 'vehicle', specifications: {}, customerName, customerEmail, label, identifier,
        visits: [], createdAt: missingCreatedAt,
      } }] })
    } else {
      warn('FOLLOWUP_DUPLICATE', 'Repeated row. The vehicle appears once in the plan.')
    }
    source.records.push({ namespace, kind: 'asset', sourceId: vehicleId, payload, payloadHash, artifactHash, location })
  }
  if (!vehicles.size)
    reject('IMPORT_EMPTY', 'No importable vehicles were found. Include customer and vehicle IDs, names, descriptions, and plates or unit numbers in the export.', 400)
  return { source, mapping: { version: mappingVersion, map: record => effects.get(record.sourceId)! } }
}

export function mitchellLinks(plan: ImportPlan): SourceLink[] {
  return plan.entries.filter(entry => !entry.erased && entry.effects.length).map(entry => {
    const customerSourceId = (entry.source.payload as Record<string, string>).CustId.trim()
    return {
      assetSourceId: entry.source.sourceId, assetSourceIdentity: entry.identity, targetId: entry.effects[0].targetId,
      customerSourceId, customerSourceIdentity: sourceIdentity(destination, plan.namespace, 'customer', customerSourceId),
    }
  })
}
