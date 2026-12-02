import { Buffer } from 'node:buffer'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/provenance/identity.ts'
import type { Json, SourceArtifact } from '../../modules/import-kit/src/types.ts'
import { parseApiJson } from '../../modules/import-kit/src/readers/numeric-lexemes.ts'
import { reject, type SnapshotObject } from './types.ts'

const entities = ['customers', 'vehicles', 'employees', 'appointments', 'repair-orders', 'jobs'] as const
export type Entity = typeof entities[number]
export type Issue = { row: number; id: number | null; reason: string; fields?: string[] }
export type MappedRow = { row: number; id: number; payload: SnapshotObject }
export const sourceId = (shop: number, id: number) => `${shop}:${id}`
export const numericId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
export const record = (value: unknown): value is SnapshotObject => !!value && typeof value === 'object' && !Array.isArray(value)
export const string = (value: unknown) => typeof value === 'string' ? value : ''
export const emailAddress = (value: string) => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
export const cleanText = (value: string, limit: number) => value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value)
export const dateTime = (value: Json | undefined) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null
  const millis = Date.parse(value), day = new Date(value.slice(0, 10) + 'T00:00:00Z')
  return Number.isFinite(millis) && Number(value.slice(11, 13)) < 24 && Number.isFinite(+day) &&
    day.toISOString().slice(0, 10) === value.slice(0, 10) ? new Date(millis).toISOString() : null
}

export function tekmetricPage(input: { entity?: unknown; shopId?: unknown; raw?: unknown }) {
  const { entity, shopId, raw } = input
  if (!entities.includes(entity as Entity) || !numericId(shopId))
    reject('TEKMETRIC_PAGE', 'Select a documented endpoint and supply its Tekmetric shop ID.', 400)
  const kind = entity as Entity
  if (typeof raw !== 'string' || !raw || Buffer.byteLength(raw) > 128 * 1024 || Buffer.from(raw).toString('utf8') !== raw)
    reject('TEKMETRIC_PAGE', 'Supply an exact UTF-8 JSON response file up to 128 KiB.', 400)

  const text = raw.replace(/^\uFEFF/, '')
  let root: Json, exact: Json, numbers: Readonly<Record<string, string>>
  try {
    const parsed = parseApiJson(text, { artifact: kind }, [], {
      preserveNumberLexeme: path => path[0] === 'content',
    } as Parameters<typeof parseApiJson>[3])
    exact = parsed.value
    numbers = parsed.context.numericLexemes
    root = JSON.parse(text)
  } catch (error) {
    if (error instanceof Error && /CREDENTIAL/i.test(error.message))
      reject('TEKMETRIC_CREDENTIAL', 'The response contains credential material. Supply an export without credentials.', 400)
    reject('TEKMETRIC_PAGE', 'Supply a JSON response with no duplicate field names.', 400)
  }
  for (const [path, number] of Object.entries(numbers)) {
    if (/^\/content\/\d+\/(id|shopId|vehicleId|customerId|repairOrderNumber|repairOrderStatusId|repairOrderStatus\/id)$/.test(path)
        && (!/^-?\d+$/.test(number) || !Number.isSafeInteger(Number(number))))
      reject('TEKMETRIC_FIELD', 'Source identifiers must be exact safe integers.', 400)
  }
  if (!record(root) || !Array.isArray(root.content) || root.content.length > 100)
    reject('TEKMETRIC_PAGE', 'Supply the original endpoint response with up to 100 records in content.', 400)
  const { number, totalPages, totalElements, numberOfElements, size } = root
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0 ||
      typeof totalPages !== 'number' || !Number.isSafeInteger(totalPages) || totalPages < 0 ||
      typeof totalElements !== 'number' || !Number.isSafeInteger(totalElements) || totalElements < root.content.length ||
      numberOfElements !== root.content.length || (totalPages ? number >= totalPages : number !== 0 || totalElements !== 0) ||
      (totalPages === 1 && totalElements !== numberOfElements) ||
      (size === 0 && (number !== 0 || totalElements !== 0 || totalPages > 1)) ||
      (size !== undefined && size !== 0 && (!numericId(size) || totalPages !== Math.ceil(totalElements / size) ||
        numberOfElements !== Math.min(size, totalElements - number * size))) ||
      (root.first !== undefined && root.first !== (number === 0)) ||
      (root.last !== undefined && root.last !== (number + 1 >= totalPages)) ||
      (root.empty !== undefined && root.empty !== (numberOfElements === 0)))
    reject('TEKMETRIC_PAGINATION', 'The page metadata must agree with the supplied result rows.', 400)

  const exactRows = (exact as {content: Json[]}).content
  const issues: Issue[] = [], rows: MappedRow[] = []
  const seen = new Map<number, string>(), conflicts = new Set<number>()
  root.content.forEach((payload, index) => {
    const row = index + 1
    if (record(payload) && (payload.shopId !== undefined || ['customers','vehicles','employees','repair-orders'].includes(kind)) && payload.shopId !== shopId)
      reject('TEKMETRIC_SHOP', `Row ${row} must identify the requested Tekmetric shop.`, 400)
    if (!record(payload) || !numericId(payload.id)) {
      issues.push({ row, id: null, reason: 'invalid_source_id' })
      return
    }
    const id = payload.id
    const canonical = canonicalJson([payload, exactRows[index]])
    const previous = seen.get(id)
    if (previous !== undefined) {
      if (previous !== canonical) conflicts.add(id)
      issues.push({ row, id, reason: previous === canonical ? 'duplicate_source_row' : 'conflicting_source_id' })
      return
    }
    seen.set(id, canonical)
    rows.push({ row, id, payload })
  })
  const accepted = rows.filter(({ row, id }) => {
    if (!conflicts.has(id)) return true
    issues.push({ row, id, reason: 'conflicting_source_id' })
    return false
  })
  const bytes = Buffer.from(raw)
  const artifact: SourceArtifact = {
    name: `tekmetric-${kind}.json`, size: bytes.length, sha256: sha256(bytes),
    original: { status: 'available', base64: bytes.toString('base64') },
  }
  return { kind, raw, shopId, rows: accepted, sourceRows: root.content.filter(record), issues, artifact, input: root.content.length, page: { number, totalPages, totalElements } }
}

export type Page = ReturnType<typeof tekmetricPage>
export function issue(row: MappedRow, reason: string, fields?: string[]): Issue {
  return { row: row.row, id: row.id, reason, ...(fields?.length ? { fields } : {}) }
}

export function pageReceipt(page: Page, carried: number, rejected: Issue[], notes: Issue[] = []) {
  const notCarried = [...page.issues, ...rejected].sort((a, b) => a.row - b.row)
  return {
    entity: page.kind, shopId: page.shopId, page: page.page, sourceDigest: page.artifact.sha256,
    counts: { in: page.input, carried, notCarried: notCarried.length },
    notCarried, notes,
  }
}
