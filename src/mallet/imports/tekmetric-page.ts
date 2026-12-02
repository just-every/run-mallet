import { Buffer } from 'node:buffer'
import {
  canonicalJson, sha256, type Json, type SourceArtifact,
} from '../../modules/import-kit/src/d1/index.ts'
import { liveCredentialRemoved, removeCredentials } from '../../modules/import-kit/src/provenance/credentials'
import { parseJson } from '../../modules/import-kit/src/readers/json'
import { reject, type SnapshotObject } from './types'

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

  let root: Json
  try {
    root = parseJson(raw.replace(/^\uFEFF/, ''), { artifact: kind })
    if (removeCredentials(root).removed.some(liveCredentialRemoved))
      reject('TEKMETRIC_CREDENTIAL', 'The response contains credential material. Supply an export without credentials.', 400)
  } catch (error) {
    if (error instanceof Error && /CREDENTIAL|credential/i.test(error.message))
      reject('TEKMETRIC_CREDENTIAL', 'The response contains credential material. Supply an export without credentials.', 400)
    reject('TEKMETRIC_PAGE', 'Supply a JSON response with no duplicate field names.', 400)
  }
  if (!record(root) || !Array.isArray(root.content) || root.content.length > 100)
    reject('TEKMETRIC_PAGE', 'Supply the original endpoint response with up to 100 records in content.', 400)
  const { number, totalPages, totalElements, numberOfElements } = root
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0 ||
      typeof totalPages !== 'number' || !Number.isSafeInteger(totalPages) || totalPages < 0 ||
      typeof totalElements !== 'number' || !Number.isSafeInteger(totalElements) || totalElements < root.content.length ||
      numberOfElements !== root.content.length || (totalPages ? number >= totalPages : number !== 0 || root.content.length !== 0))
    reject('TEKMETRIC_PAGINATION', 'The page metadata must agree with the supplied result rows.', 400)

  const issues: Issue[] = [], rows: MappedRow[] = []
  const seen = new Map<number, string>(), conflicts = new Set<number>()
  root.content.forEach((payload, index) => {
    const row = index + 1
    if (!record(payload) || !numericId(payload.id)) {
      issues.push({ row, id: null, reason: 'invalid_source_id' })
      return
    }
    const id = payload.id
    if (payload.shopId !== undefined && payload.shopId !== shopId)
      reject('TEKMETRIC_SHOP', `Row ${row} does not belong to the requested Tekmetric shop.`, 400)
    const canonical = canonicalJson(payload)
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
