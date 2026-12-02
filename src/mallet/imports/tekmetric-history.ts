import type { Actor, Authority } from '../auth'
import type { AuditEntry } from '../audit'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/provenance/identity'
import { importPredicate } from './context'
import { reject } from './types'
import { issue, numericId, type Page } from './tekmetric-page'
import { tekmetricAccountId, tekmetricVehicleId } from './tekmetric-register'
import { historyKind, sourceOrderFacts, tekmetricMoney, tekmetricSource, type HistoryMoney, type TekmetricOrder } from './tekmetric-source'

type AssetMatch = { id: string; label: string; vin: string; accountId: string | null }
type Unmatched = 'missing_vin' | 'unknown_vin' | 'ambiguous_vin'
type ReviewRow = { order: TekmetricOrder; asset: AssetMatch | null; unmatched: Unmatched | null }

function ownerPredicate(actor: Actor, authority: Authority) {
  if (actor.role !== 'owner') reject('FORBIDDEN', 'Only the shop owner can import Tekmetric history.', 403)
  return importPredicate(actor, authority)
}

async function prepare(db: D1Database, actor: Actor, authority: Authority, raw: unknown, page?: Page) {
  const grant = ownerPredicate(actor, authority)
  const capture = tekmetricSource(raw, page)
  const orderIds = JSON.stringify(capture.orders.map(order => order.id))
  const vins = JSON.stringify([...new Set([...capture.vehicles.values()].map(vehicle => vehicle.vin).filter(Boolean))])
  const vehicleIds = JSON.stringify([...new Set([...capture.vehicles.keys(), ...capture.orders.map(order => order.vehicleId)])])
  const nativeIds = JSON.stringify(page?.sourceRows.flatMap(payload => numericId(payload.vehicleId) ? [tekmetricVehicleId(page.shopId, payload.vehicleId)] : []) ?? [])
  const accounts = JSON.stringify(page?.sourceRows.flatMap(payload => numericId(payload.customerId) ? [tekmetricAccountId(page.shopId, payload.customerId)] : []) ?? [])
  const [gate, existing, vehicles, source, erased] = await db.batch([
    db.prepare(`SELECT version, CASE WHEN (${grant.sql}) THEN 1 ELSE 0 END AS allowed FROM mallet_meta WHERE id=1`).bind(...grant.params!),
    db.prepare("SELECT value FROM mallet_records WHERE kind='tekmetricOrder' AND id IN (SELECT value FROM json_each(?))")
      .bind(orderIds),
    db.prepare(`SELECT id, json_extract(value,'$.label') AS label, json_extract(value,'$.customerAccountId') AS accountId, upper(trim(json_extract(value,'$.identifier'))) AS vin
      FROM mallet_records WHERE kind='asset' AND coalesce(json_extract(value,'$.assetType'),'vehicle')='vehicle'
        AND json_extract(value,'$.privacyErasedAt') IS NULL
        AND (id IN (SELECT value FROM json_each(?)) OR upper(trim(json_extract(value,'$.identifier'))) IN (
          SELECT value FROM json_each(?) UNION ALL SELECT json_extract(value,'$.vin')
          FROM mallet_records WHERE kind='tekmetricOrder' AND id IN (SELECT value FROM json_each(?))
        )) ORDER BY id`).bind(nativeIds, vins, orderIds),
    db.prepare('SELECT withdrawn_at FROM mallet_tekmetric_sources WHERE digest=?').bind(capture.sourceDigest),
    db.prepare(`SELECT 1 FROM mallet_records a WHERE json_extract(a.value,'$.privacyErasedAt') IS NOT NULL AND (
      (a.kind='customerAccount' AND a.id IN (SELECT value FROM json_each(?))) OR
      (a.kind='asset' AND (a.id IN (SELECT value FROM json_each(?)) OR upper(trim(json_extract(a.value,'$.identifier'))) IN (SELECT value FROM json_each(?))
        OR EXISTS(SELECT 1 FROM mallet_records o WHERE o.kind='tekmetricOrder'
          AND json_extract(o.value,'$.shopId')=? AND json_extract(o.value,'$.vehicleId') IN (SELECT value FROM json_each(?))
          AND (a.id=json_extract(o.value,'$.assetId') OR upper(trim(json_extract(a.value,'$.identifier')))=json_extract(o.value,'$.vin'))))
      )) LIMIT 1`).bind(accounts, nativeIds, vins, capture.shopId, vehicleIds),
  ])
  const state = gate.results[0] as { version: number; allowed: number } | undefined
  if (!state?.allowed) reject('FORBIDDEN', 'The current owner session cannot import Tekmetric history.', 403)
  const savedSource = source.results[0] as { withdrawn_at: string | null } | undefined
  if (savedSource?.withdrawn_at || erased.results.length)
    reject('TEKMETRIC_SOURCE_WITHDRAWN', 'This file contains repair history affected by customer erasure and cannot be imported again.')
  const prior = new Map((existing.results as {value:string}[]).map(row => {
    const order = JSON.parse(String(row.value)) as TekmetricOrder
    return [order.id, order] as const
  }))
  const matches = new Map<string, AssetMatch[]>()
  const native = new Map((vehicles.results as AssetMatch[]).map(asset => [asset.id, asset]))
  for (const asset of vehicles.results as AssetMatch[]) {
    const group = matches.get(asset.vin) ?? []
    group.push(asset)
    matches.set(asset.vin, group)
  }

  const changes: { order: TekmetricOrder; beforeRevision: number | null }[] = []
  const sums: HistoryMoney = { totalSales: 0 }
  const amountsSupplied: Partial<Record<keyof HistoryMoney, number>> = {}
  const pageRows = new Map(page?.rows.map(row => [row.id, row]))
  let matchedTotalSales = 0
  const rows = capture.orders.map((source): ReviewRow => {
    const saved = prior.get(source.id)
    if (saved && (sourceOrderFacts(saved) !== sourceOrderFacts(source) || (saved.vin && source.vin && saved.vin !== source.vin) ||
        (saved.customerId !== undefined && source.customerId !== undefined && saved.customerId !== source.customerId)))
      reject('TEKMETRIC_ORDER_CHANGED', `Tekmetric RO ${source.repairOrderNumber} differs from its retained source record. The original was preserved.`)
    const imported = page ? native.get(tekmetricVehicleId(source.shopId, source.vehicleId)) : undefined
    const importedVin = imported?.vin && /^[A-HJ-NPR-Z0-9]{17}$/.test(imported.vin) ? imported.vin : null
    const vin = saved?.vin ?? source.vin ?? importedVin
    const candidates = vin ? matches.get(vin) ?? [] : []
    const match = imported ?? (candidates.length === 1 ? candidates[0] : null)
    const assetId = saved?.assetId ?? match?.id ?? null
    // Only a source customer explicitly matching the imported vehicle's account
    // may see the historical visit. VIN similarity alone never publishes it.
    const customerId = saved?.customerId ?? ((!saved || saved.sourceDigest === source.sourceDigest) && imported && imported.id === assetId && source.customerId &&
      imported.accountId === tekmetricAccountId(source.shopId, source.customerId) ? source.customerId : undefined)
    const input = pageRows.get(source.sourceId)
    if (input && input.payload.customerId != null && customerId !== input.payload.customerId)
      capture.notes.push(issue(input, 'customer_link_retained_in_original_only', ['customerId']))
    const changed = !saved || saved.assetId !== assetId || saved.vin !== vin || saved.customerId !== customerId
    const { customerId: _, ...facts } = saved ?? source
    const order = changed ? { ...facts, ...(customerId === undefined ? {} : { customerId }), vin, assetId, version: (saved?.version ?? 0) + 1 } : saved
    if (changed) changes.push({ order, beforeRevision: saved?.version ?? null })
    for (const [key] of tekmetricMoney) {
      const cents = order.totals[key]
      if (cents !== undefined) {
        sums[key] = (sums[key] ?? 0) + cents
        amountsSupplied[key] = (amountsSupplied[key] ?? 0) + 1
      }
    }
    if (assetId) matchedTotalSales += order.totals.totalSales
    const unmatched = assetId ? null : !vin ? 'missing_vin' : candidates.length > 1 ? 'ambiguous_vin' : 'unknown_vin'
    return { order, asset: match?.id === assetId ? match : null, unmatched }
  })
  // Exact file bytes and chosen links are reviewed together. Applying a review does
  // not invalidate its own fingerprint when a saved order is replayed.
  const fingerprint = sha256(canonicalJson({
    mapping: page ? 'tekmetric-api-history-v1' : 'tekmetric-posted-history-v1', sourceDigest: capture.sourceDigest,
    vehicles: rows.map(({ order, unmatched }) => [order.id, order.vin, order.assetId, unmatched, ...(page ? [order.customerId ?? null] : [])]),
  }))
  const preview = {
    fingerprint, shopId: capture.shopId, capturedAt: capture.capturedAt, sourceDigest: capture.sourceDigest,
    morePages: capture.morePages, rows, rejected: capture.rejected, notes: capture.notes, totals: sums, amountsSupplied, matchedTotalSales,
    matched: rows.filter(row => !row.unmatched).length,
    unmatched: rows.filter(row => row.unmatched).length,
  }
  return { grant, version: state.version, preview, changes, orderIds, original: capture.original, savedSource }
}

export async function hasTekmetricHistory(db: Pick<import('../../modules/import-kit/src/d1/types').D1Database, 'prepare'>, assetId: string) {
  return !!await db.prepare("SELECT 1 FROM mallet_records WHERE kind='tekmetricOrder' AND json_extract(value,'$.assetId')=? LIMIT 1").bind(assetId).first()
}

/** Preview selects the current register and history without creating a draft or audit entry. */
export async function previewTekmetric(db: D1Database, actor: Actor, authority: Authority, raw: unknown, page?: Page) {
  return (await prepare(db, actor, authority, raw, page)).preview
}
export type TekmetricPreview = Awaited<ReturnType<typeof previewTekmetric>>

export async function readTekmetricOriginal(db: D1Database, actor: Actor, authority: Authority, digest: string) {
  const grant = ownerPredicate(actor, authority)
  if (!/^[a-f0-9]{64}$/.test(digest)) reject('NOT_FOUND', 'That Tekmetric original does not exist.', 404)
  const row = await db.prepare(`SELECT EXISTS(SELECT 1 WHERE ${grant.sql}) AS allowed,
    (SELECT original FROM mallet_tekmetric_sources WHERE digest=?) AS original`)
    .bind(...grant.params!, digest).first<{allowed: number; original: string | null}>()
  if (!row?.allowed) reject('FORBIDDEN', 'The current owner session cannot read Tekmetric originals.', 403)
  if (row.original === null) reject('NOT_FOUND', 'That Tekmetric original is unavailable.', 404)
  return row.original
}

export async function applyTekmetric(db: D1Database, actor: Actor, authority: Authority, raw: unknown, fingerprint: unknown, page?: Page) {
  ownerPredicate(actor, authority)
  if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint))
    reject('TEKMETRIC_APPROVAL', 'Supply the review fingerprint from Preview Tekmetric history.', 400)
  for (let attempt = 0; attempt < 2; attempt++) {
    const { grant, version, preview, changes, orderIds, original, savedSource } = await prepare(db, actor, authority, raw, page)
    if (preview.fingerprint !== fingerprint)
      reject('TEKMETRIC_REVIEW_CHANGED', 'The file or vehicle matches changed. Preview the file again before applying.')
    const receipt = {
      fingerprint, sourceDigest: preview.sourceDigest, orders: preview.rows.length, matched: preview.matched, unmatched: preview.unmatched,
      totals: preview.totals, added: changes.filter(change => change.beforeRevision === null).length,
      updated: changes.filter(change => change.beforeRevision !== null).length,
    }
    if (!preview.rows.length || (!changes.length && savedSource)) return receipt
    const audit: AuditEntry = {
      id: crypto.randomUUID(), version: 1, action: 'import.tekmetric.apply', at: new Date().toISOString(),
      actor: { id: actor.id, name: actor.name, role: actor.role }, policy: 'reviewed-import-v1',
      changes: changes.map(({order, beforeRevision}) => ({ kind: historyKind, id: order.id, beforeRevision, afterRevision: order.version })),
      evidence: [fingerprint, preview.sourceDigest],
    }
    try {
      await db.batch([
        db.prepare(`INSERT INTO mallet_assert(ok) SELECT CASE WHEN (${grant.sql})
          AND EXISTS(SELECT 1 FROM mallet_meta WHERE id=1 AND version=?) THEN 1 ELSE 0 END`).bind(...grant.params!, version),
        ...(!savedSource ? [db.prepare('INSERT INTO mallet_tekmetric_sources(digest,order_ids,original) VALUES(?,?,?)')
          .bind(preview.sourceDigest, orderIds, original)] : []),
        db.prepare(`INSERT INTO mallet_records(kind,id,revision,value)
          SELECT 'tekmetricOrder',json_extract(value,'$.id'),json_extract(value,'$.version'),value FROM json_each(?) WHERE 1
          ON CONFLICT(kind,id) DO UPDATE SET revision=excluded.revision,value=excluded.value`)
          .bind(JSON.stringify(changes.map(change => change.order))),
        db.prepare("INSERT INTO mallet_records(kind,id,revision,value) VALUES('audit',?,1,?)").bind(audit.id, JSON.stringify(audit)),
        db.prepare('DELETE FROM mallet_assert'),
      ])
      return receipt
    } catch (error) {
      if (!/CHECK constraint failed.*(?:mallet_assert|ok)/i.test(String(error))) throw error
    }
  }
  reject('TEKMETRIC_REVIEW_CHANGED', 'The vehicle register, history or session changed. Preview the file again before applying.')
}
export type TekmetricReceipt = Awaited<ReturnType<typeof applyTekmetric>>
