import { Buffer } from 'node:buffer'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/provenance/identity.ts'
import { liveCredentialRemoved, removeCredentials } from '../../modules/import-kit/src/provenance/credentials.ts'
import { parseApiJson } from '../../modules/import-kit/src/readers/numeric-lexemes.ts'
import { ImportError, reject } from './types.ts'
import { issue, numericId, type Issue, type Page } from './tekmetric-page.ts'

export const tekmetricLimits = { bytes: 128 * 1024, orders: 100 } as const
export const historyKind = 'tekmetricOrder'
export const tekmetricMoney = [
  ['totalSales', 'Total sales'], ['taxes', 'Taxes'], ['amountPaid', 'Amount paid'],
  ['laborSales', 'Labor sales'], ['partsSales', 'Parts sales'], ['subletSales', 'Sublet sales'],
  ['feeTotal', 'Fees'], ['discountTotal', 'Discounts'],
] as const
const moneyFields = new Set<string>(tekmetricMoney.map(([field]) => field))
export type HistoryMoney = Partial<Record<typeof tekmetricMoney[number][0], number>> & { totalSales: number }
export type TekmetricOrder = {
  id: string
  version: number
  shopId: number
  sourceId: number
  repairOrderNumber: number
  vehicleId: number
  customerId?: number
  apiPage?: true
  statusId: 5 | 6
  postedDate: string
  totals: HistoryMoney
  vin: string | null
  assetId: string | null
  sourceDigest: string
  capturedAt: string | null
}
type SourceOrder = Omit<TekmetricOrder, 'version' | 'assetId'>

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    reject('TEKMETRIC_SHAPE', `${label} must be a JSON object.`, 400)
  return value as Record<string, unknown>
}

function positiveId(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    reject('TEKMETRIC_FIELD', `${label} must be a positive integer.`, 400)
  return value
}

function timestamp(value: unknown, label: string): string {
  const date = typeof value === 'string' ? value.slice(0, 10) : ''
  const day = new Date(date + 'T00:00:00Z')
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
      || !Number.isFinite(Date.parse(value)) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date)
    reject('TEKMETRIC_FIELD', `${label} must be an ISO timestamp with a timezone.`, 400)
  return value
}

function vin(value: unknown): string | null {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !/^[A-HJ-NPR-Z0-9]{17}$/i.test(value.trim()))
    reject('TEKMETRIC_FIELD', 'Each supplied VIN must have 17 valid characters.', 400)
  return value.trim().toUpperCase()
}

function totals(row: Record<string, unknown>, label: string, index: number, numericLexemes: Readonly<Record<string, string>>): HistoryMoney {
  const result: HistoryMoney = { totalSales: 0 }
  for (const [key] of tekmetricMoney) {
    const value = row[key]
    if (value == null && key !== 'totalSales') continue
    const lexeme = numericLexemes[`/content/${index}/${key}`]
    if (typeof value !== 'string' || value !== lexeme || !/^-?\d+$/.test(lexeme) || Math.abs(Number(value)) > 1e11)
      reject('TEKMETRIC_MONEY', `${label} ${key} must be an integer amount in cents.`, 400)
    result[key] = Number(value)
  }
  return result
}

export function decodeTekmetricFile(bytes: Uint8Array): string {
  if (!bytes.byteLength || bytes.byteLength > tekmetricLimits.bytes)
    reject('TEKMETRIC_LIMIT', 'Choose a nonempty Tekmetric JSON file up to 128 KiB.', 400)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    reject('TEKMETRIC_SHAPE', 'The Tekmetric file must be valid UTF-8 JSON.', 400)
  }
}

export function tekmetricSource(raw: unknown, page?: Page) {
  if (typeof raw !== 'string' || !raw || Buffer.byteLength(raw, 'utf8') > tekmetricLimits.bytes)
    reject('TEKMETRIC_LIMIT', 'Choose a nonempty Tekmetric JSON file up to 128 KiB.', 400)
  if (Buffer.from(raw, 'utf8').toString('utf8') !== raw)
    reject('TEKMETRIC_SHAPE', 'The Tekmetric file must be valid UTF-8 JSON.', 400)
  let parsed, numericLexemes
  try {
    const result = parseApiJson(raw.replace(/^\uFEFF/, ''), { artifact: 'Tekmetric repair orders' }, [], {
      preserveNumberLexeme: path => path.length === 3 && path[0] === 'content' && moneyFields.has(String(path[2])),
    } as Parameters<typeof parseApiJson>[3])
    parsed = result.value
    numericLexemes = result.context.numericLexemes
  } catch (error) {
    if (error instanceof Error && error.message.includes('CREDENTIAL'))
      reject('TEKMETRIC_SOURCE', 'Upload response data without credentials or request headers.', 400)
    reject('TEKMETRIC_SHAPE', 'The Tekmetric file must be valid JSON with no duplicate field names.', 400)
  }
  const capture = object(parsed, 'The repair order capture')
  try {
    if (removeCredentials(parsed).removed.some(liveCredentialRemoved)) throw new Error('credential')
  }
  catch { reject('TEKMETRIC_SOURCE', 'Upload response data without credentials or request headers.', 400) }
  if (!Array.isArray(capture.content) || (!page && !capture.content.length) || capture.content.length > tekmetricLimits.orders)
    reject('TEKMETRIC_LIMIT', 'Include 1 to 100 closed repair orders in the content array.', 400)
  if (capture.vehicles !== undefined && (!Array.isArray(capture.vehicles) || capture.vehicles.length > tekmetricLimits.orders))
    reject('TEKMETRIC_SHAPE', 'Include up to 100 vehicle objects in the optional vehicles array.', 400)

  const sourceDigest = sha256(raw)
  const capturedAt = capture.capturedAt === undefined ? null : timestamp(capture.capturedAt, 'capturedAt')
  const vehicles = new Map<number, { vin: string | null; shopId?: number }>()
  for (const value of capture.vehicles ?? []) {
    const vehicle = object(value, 'Vehicle')
    const id = positiveId(vehicle.id, 'Vehicle ID')
    if (vehicles.has(id)) reject('TEKMETRIC_DUPLICATE', 'The file contains a duplicate vehicle ID.', 400)
    vehicles.set(id, { vin: vin(vehicle.vin), shopId: vehicle.shopId === undefined ? undefined : positiveId(vehicle.shopId, 'Vehicle shop ID') })
  }

  const ids = new Set<number>(), rejected: Issue[] = [], notes: Issue[] = []
  const selected = new Map(page?.rows.map(row => [row.row - 1, row]))
  const orders = capture.content.flatMap((value, index): SourceOrder[] => {
    const entry = selected.get(index)
    if (page && !entry) return []
    try {
      const label = `Repair order ${index + 1}`, row = object(value, label)
      const sourceId = positiveId(row.id, label + ' ID')
      if (ids.has(sourceId)) reject('TEKMETRIC_DUPLICATE', 'The file contains a duplicate repair order ID.', 400)
      ids.add(sourceId)
      const shopId = positiveId(row.shopId, label + ' shop ID')
      const statusId = row.repairOrderStatus === undefined ? row.repairOrderStatusId : object(row.repairOrderStatus, label + ' status').id
      if ((statusId !== 5 && statusId !== 6) || (row.repairOrderStatusId !== undefined && row.repairOrderStatusId !== statusId) || row.deletedDate != null)
        reject('TEKMETRIC_STATUS', `${label} must be posted or posted to accounts receivable and still present in Tekmetric.`, 400)
      const vehicleId = positiveId(row.vehicleId, label + ' vehicle ID'), vehicle = vehicles.get(vehicleId)
      if (vehicle?.shopId !== undefined && vehicle.shopId !== shopId)
        reject('TEKMETRIC_SHOP', 'The vehicle and repair order must come from the same Tekmetric shop.', 400)
      const repairOrderNumber = positiveId(row.repairOrderNumber, label + ' number')
      const postedDate = timestamp(row.postedDate, label + ' postedDate')
      if ([capture.currency, capture.currencyCode, row.currency, row.currencyCode].some(currency => currency != null && currency !== 'USD'))
        reject('TEKMETRIC_CURRENCY', `${label} must use USD to appear in this workshop's dollar history.`, 400)
      const money = totals(row, label, index, numericLexemes)
      if (entry) {
        const stored = ['id','shopId','vehicleId','customerId','repairOrderNumber','repairOrderStatus','repairOrderStatusId', 'postedDate','deletedDate', ...moneyFields]
        const fields = Object.keys(row).filter(key => !stored.includes(key) && row[key] != null && row[key] !== '')
        if (fields.length) notes.push(issue(entry, 'fields_retained_in_original', fields.sort()))
        for (const field of fields) {
          if (/https?:\/\//i.test(JSON.stringify(row[field]))) notes.push(issue(entry, 'external_links_in_original_only', [field]))
        }
      }
      return [{
        id: `tekmetric:${shopId}:${sourceId}`, shopId, sourceId, vehicleId, statusId,
        ...(page ? { apiPage: true as const } : {}),
        ...(page && numericId(row.customerId) ? { customerId: row.customerId } : {}),
        repairOrderNumber, postedDate, totals: money,
        vin: vehicle?.vin ?? null, sourceDigest, capturedAt,
      }]
    } catch (error) {
      if (!entry || !(error instanceof ImportError)) throw error
      rejected.push(issue(entry, entry.payload.deletedDate != null ? 'deleted_in_source' :
        error.code === 'TEKMETRIC_STATUS' ? 'order_is_not_posted' : error.code.toLowerCase()))
      return []
    }
  })
  const shopId = page?.shopId ?? orders[0].shopId
  if (orders.some(order => order.shopId !== shopId) || [...vehicles.values()].some(vehicle => vehicle.shopId !== undefined && vehicle.shopId !== shopId))
    reject('TEKMETRIC_SHOP', 'Use a capture from one Tekmetric shop per file.', 400)
  return { orders, vehicles, shopId, sourceDigest, capturedAt, rejected, notes, original: raw, morePages: typeof capture.totalPages === 'number' && capture.totalPages > 1 }
}

/** Same source order across pages or files, independent of VIN enrichment and capture metadata. */
export function sourceOrderFacts(order: SourceOrder) {
  const { repairOrderNumber, vehicleId, statusId, postedDate, totals } = order
  return canonicalJson({ repairOrderNumber, vehicleId, statusId, postedDate, totals })
}
