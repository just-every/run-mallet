import { Buffer } from 'node:buffer'
import { read, utils } from 'xlsx'
import { canonicalJson, sha256, type Diagnostic, type ImportMapping, type SourceBundle, type SourceRecord } from '../../modules/import-kit/src/d1/index.ts'
import { assertNoCredentials } from '../../modules/import-kit/src/provenance/identity.ts'
import { checkShopmonkeyXlsx } from './shopmonkey-xlsx.ts'
import { missingCreatedAt } from './snapshots.ts'
import { reject } from './types.ts'

export const shopmonkey = {
  name: 'Shopmonkey Paid Invoices',
  namespace: 'shopmonkey:paid-invoices',
  mappingVersion: 'shopmonkey-paid-invoices-vehicles-v1',
  maxBytes: 128 * 1024,
}
const maxRows = 100
const maxColumns = 128
const headers = {
  order: ['order #', 'order number', 'invoice #'],
  first: ['first name', 'customer first', 'customer first name', 'customer (first)'],
  last: ['last name', 'customer last', 'customer last name', 'customer (last)'],
  company: ['company', 'company name', 'customer company', 'customer company name', 'customer (company)'],
  customer: ['customer', 'customer name'],
  vehicle: ['vehicle'],
  vin: ['vin'],
  plate: ['license plate', 'plate'],
  invoiced: ['invoiced date'],
  paid: ['fully paid date'],
} as const
type Cell = string | number | boolean | null
type Vehicle = { customerName: string; label: string; identifier: string }
type Candidate = { row: number; vehicle: Vehicle; vin: string; plate: string }
const cellText = (cell: Cell | undefined) => typeof cell === 'string' || typeof cell === 'number' ? String(cell).trim() : ''
const validText = (value: string, max: number) => value.length <= max && !/[\u0000-\u001f\u007f]/.test(value)
export const fieldCustodyCode = 'SHOPMONKEY_ORIGINAL_ONLY'

export function shopmonkeySource(base64: unknown): { source: SourceBundle; mapping: ImportMapping } {
  if (typeof base64 !== 'string' || !base64)
    reject('IMPORT_FILE', 'Choose the XLS or XLSX workbook downloaded from Shopmonkey Paid Invoices.', 400)
  if (base64.length > 4 * Math.ceil(shopmonkey.maxBytes / 3))
    reject('IMPORT_LIMIT', 'The workbook exceeds 128 KiB. Export a smaller date range in Shopmonkey.', 413)
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > shopmonkey.maxBytes || bytes.toString('base64') !== base64)
    reject('IMPORT_FILE', 'Upload a valid Shopmonkey workbook of up to 128 KiB.', 400)
  const signature = bytes.subarray(0, 8).toString('hex')
  const extension = signature === 'd0cf11e0a1b11ae1' ? 'xls' : signature.startsWith('504b0304') ? 'xlsx' : ''
  if (!extension) reject('IMPORT_FILE', 'Use the original Excel workbook from Shopmonkey Paid Invoices.', 400)
  const name = `shopmonkey-paid-invoices.${extension}`

  let workbook
  try {
    if (extension === 'xlsx') checkShopmonkeyXlsx(bytes)
    workbook = read(bytes, { type: 'buffer', sheets: 0, sheetRows: maxRows + 3, cellHTML: false })
  } catch {
    reject('IMPORT_FILE', 'Mallet could not read this Excel workbook. Download it again from Shopmonkey.', 400)
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (workbook.SheetNames.length !== 1 || !sheet?.['!ref'])
    reject('IMPORT_SHAPE', 'Use the single worksheet exported by Shopmonkey Paid Invoices.', 400)
  const range = utils.decode_range(sheet['!fullref'] ?? sheet['!ref'])
  if (range.e.r - range.s.r > maxRows + 1 || range.e.c - range.s.c >= maxColumns)
    reject('IMPORT_LIMIT', 'The workbook has too many rows or columns. Export at most 100 invoice rows at a time.', 400)
  const rows = utils.sheet_to_json<Cell[]>(sheet, { header: 1, raw: true, defval: null })
  const labels = rows[0]?.map(cellText) ?? []
  const header = labels.map(label => label.toLowerCase().replace(/\s+/g, ' '))
  const findColumn = (key: keyof typeof headers) => {
    const labels: readonly string[] = headers[key]
    const matches = header.flatMap((label, index) => labels.includes(label) ? [index] : [])
    if (matches.length > 1) reject('IMPORT_SHAPE', `Keep only one ${labels[0]} column in the export.`, 400)
    return matches[0] ?? -1
  }
  const columns = Object.fromEntries(Object.keys(headers).map(key => [key, findColumn(key as keyof typeof headers)])) as Record<keyof typeof headers, number>
  if ([columns.order, columns.vehicle, columns.invoiced, columns.paid].includes(-1) ||
      [columns.vin, columns.plate].every(column => column < 0) ||
      [columns.first, columns.last, columns.company, columns.customer].every(column => column < 0)) {
    reject('IMPORT_SHAPE', 'Export Paid Invoices with Order #, customer name, Vehicle, VIN or License Plate, Invoiced Date, and Fully Paid Date visible.', 400)
  }

  const diagnostics: Diagnostic[] = []
  const warn = (row: number, code: string, message: string) =>
    diagnostics.push({ severity: 'warning', code, message: `Row ${row}: ${message}`, location: { artifact: name, row } })
  const invoices = rows.slice(1).flatMap((cells, index) => {
    const row = range.s.r + index + 2
    if (!cells.some(cell => cell !== null && cell !== '')) return []
    // The optional totals footer has no invoice date, vehicle or customer.
    const get = (key: keyof typeof columns) => cellText(cells[columns[key]])
    const hasInvoiceDetails = get('invoiced') || get('paid') || get('vehicle') || get('first') || get('last') || get('company') || get('customer')
    if ((!get('order') || /^totals?$/i.test(get('order'))) && !hasInvoiceDetails && index === rows.length - 2) {
      if (!get('order')) warn(row, 'SHOPMONKEY_INCOMPLETE', 'Skipped. This row has no order number or vehicle or customer details.')
      return []
    }
    return [{ row, cells }]
  })
  if (invoices.length > maxRows) reject('IMPORT_LIMIT', 'Export at most 100 invoice rows at a time.', 400)
  // The kit scans JSON originals itself. For workbooks scan cell values and
  // hyperlink targets before retaining the exact binary export.
  for (const { cells } of invoices) {
    assertNoCredentials(Object.fromEntries(header.flatMap((key, column) => key ? [[key, cells[column]]] : [])))
  }
  for (const [address, cell] of Object.entries(sheet)) {
    if (!address.startsWith('!')) {
      assertNoCredentials(cell.v)
      if (cell.f) assertNoCredentials(cell.f)
      if (cell.l) assertNoCredentials(cell.l.Target)
      for (const comment of cell.c ?? []) assertNoCredentials(comment.t)
    }
  }
  const vehicleColumns = new Set([columns.first, columns.last, columns.company, columns.customer, columns.vehicle, columns.vin, columns.plate])
  labels.forEach((label, column) => {
    if (vehicleColumns.has(column) || (!label && !invoices.some(({ cells }) => cellText(cells[column])))) return
    const reference = `Column ${utils.encode_col(range.s.c + column)}`
    const description = label && validText(label, 80) ? `${reference} (${label})` : reference
    diagnostics.push({ severity: 'warning', code: fieldCustodyCode, message: `${description} stays in the original workbook only.`, location: { artifact: name } })
  })
  const candidates: Candidate[] = []
  for (const { row, cells } of invoices) {
    const get = (key: keyof typeof columns) => cellText(cells[columns[key]])
    const customerName = get('company') || [get('first'), get('last')].filter(Boolean).join(' ') || get('customer')
    const label = get('vehicle')
    const vin = get('vin').toUpperCase()
    const plateCell = columns.plate < 0 ? undefined : sheet[utils.encode_cell({ r: row - 1, c: range.s.c + columns.plate })]
    const plate = cellText(plateCell?.t === 'n' ? plateCell.w ?? plateCell.v : cells[columns.plate]).toUpperCase()
    const identifier = vin || plate
    if (!get('order') || !customerName || !label || !identifier) {
      warn(row, 'SHOPMONKEY_INCOMPLETE', 'Skipped. An order number, customer name, vehicle, and VIN or plate are required.')
    } else if (!validText(customerName, 200) || !validText(label, 200) || !validText(identifier, 100)) {
      warn(row, 'SHOPMONKEY_INVALID_FIELD', 'Skipped. A name, vehicle, or identifier exceeds the register limit or contains control characters.')
    } else {
      candidates.push({ row, vehicle: { customerName, label, identifier }, vin, plate })
    }
  }

  const groups = new Map<string, Candidate[]>()
  const platesWithVin = new Set(candidates.filter(item => item.vin && item.plate).map(item => item.plate))
  for (const item of candidates) {
    if (!item.vin && platesWithVin.has(item.plate)) {
      warn(item.row, 'SHOPMONKEY_PLATE_WITH_VIN', 'Skipped the plate-only row because the export also lists this plate with a VIN.')
      continue
    }
    const key = item.vehicle.identifier
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }

  const artifactHash = sha256(bytes)
  const records: SourceRecord[] = []
  for (const [identifier, group] of groups) {
    const [first, ...repeats] = group
    const payload = first.vehicle
    const payloadHash = sha256(canonicalJson(payload))
    if (repeats.some(item => canonicalJson(item.vehicle) !== canonicalJson(payload))) {
      for (const item of group)
        warn(item.row, 'SHOPMONKEY_CONFLICT', 'Skipped. The same VIN or plate has conflicting customer names or vehicle descriptions in this export.')
      continue
    }
    for (const item of repeats)
      warn(item.row, 'SHOPMONKEY_DUPLICATE', `The same vehicle is already represented by row ${first.row}.`)
    records.push({ namespace: shopmonkey.namespace, kind: 'asset', sourceId: sha256(identifier),
      payload, payloadHash, artifactHash, location: { artifact: name, row: first.row } })
  }
  diagnostics.sort((a, b) => (a.location?.row ?? 0) - (b.location?.row ?? 0))
  return {
    source: { records, diagnostics, artifacts: [{ name, sha256: artifactHash, size: bytes.length, original: { status: 'available', base64 } }] },
    mapping: {
      version: shopmonkey.mappingVersion,
      map(record) {
        const id = `sm-${record.sourceId.slice(0, 32)}`
        return { effects: [{ targetKind: 'asset', targetId: id, value: {
          ...(record.payload as Vehicle), id, version: 1, assetType: 'vehicle', specifications: {},
          customerEmail: '', visits: [], createdAt: missingCreatedAt,
        } }] }
      },
    },
  }
}
