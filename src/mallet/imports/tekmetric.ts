import type { Actor, Authority } from '../auth'
import type { AuditEntry } from '../audit'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/provenance/identity'
import { importPredicate } from './context'
import { reject } from './types'
import { historyKind, sourceOrderFacts, tekmetricMoney, tekmetricSource, type HistoryMoney, type TekmetricOrder } from './tekmetric-source'

type AssetMatch = { id: string; label: string; vin: string }
type Unmatched = 'missing_vin' | 'unknown_vin' | 'ambiguous_vin'
type ReviewRow = { order: TekmetricOrder; asset: AssetMatch | null; unmatched: Unmatched | null }

function ownerPredicate(actor: Actor, authority: Authority) {
  if (actor.role !== 'owner') reject('FORBIDDEN', 'Only the shop owner can import Tekmetric history.', 403)
  return importPredicate(actor, authority)
}

async function prepare(db: D1Database, actor: Actor, authority: Authority, raw: unknown) {
  const grant = ownerPredicate(actor, authority)
  const capture = tekmetricSource(raw)
  const [gate, existing, vehicles] = await db.batch([
    db.prepare(`SELECT version, CASE WHEN (${grant.sql}) THEN 1 ELSE 0 END AS allowed FROM mallet_meta WHERE id=1`).bind(...grant.params!),
    db.prepare("SELECT value FROM mallet_records WHERE kind='tekmetricOrder' AND id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(capture.orders.map(order => order.id))),
    db.prepare(`SELECT id, json_extract(value,'$.label') AS label, upper(trim(json_extract(value,'$.identifier'))) AS vin
      FROM mallet_records WHERE kind='asset' AND coalesce(json_extract(value,'$.assetType'),'vehicle')='vehicle'
        AND json_extract(value,'$.privacyErasedAt') IS NULL
        AND upper(trim(json_extract(value,'$.identifier'))) IN (SELECT value FROM json_each(?)) ORDER BY id`)
      .bind(JSON.stringify([...new Set(capture.orders.map(order => order.vin).filter(Boolean))])),
  ])
  const state = gate.results[0] as { version: number; allowed: number } | undefined
  if (!state?.allowed) reject('FORBIDDEN', 'The current owner session cannot import Tekmetric history.', 403)
  const prior = new Map((existing.results as {value:string}[]).map(row => {
    const order = JSON.parse(String(row.value)) as TekmetricOrder
    return [order.id, order] as const
  }))
  const matches = new Map<string, AssetMatch[]>()
  for (const asset of vehicles.results as AssetMatch[]) {
    const group = matches.get(asset.vin) ?? []
    group.push(asset)
    matches.set(asset.vin, group)
  }

  const changes: { order: TekmetricOrder; beforeRevision: number | null }[] = []
  const sums: HistoryMoney = { totalSales: 0 }
  let matchedTotalSales = 0
  const rows = capture.orders.map((source): ReviewRow => {
    const saved = prior.get(source.id)
    if (saved && (sourceOrderFacts(saved) !== sourceOrderFacts(source) || (saved.vin && source.vin && saved.vin !== source.vin)))
      reject('TEKMETRIC_ORDER_CHANGED', `Tekmetric RO ${source.repairOrderNumber} differs from its retained source record. The original was preserved.`)
    const candidates = source.vin ? matches.get(source.vin) ?? [] : []
    const match = candidates.length === 1 ? candidates[0] : null
    const assetId = saved?.assetId ?? match?.id ?? null
    const vin = saved?.vin ?? source.vin
    const changed = !saved || saved.assetId !== assetId || saved.vin !== vin
    const order = changed ? { ...(saved ?? source), vin, assetId, version: (saved?.version ?? 0) + 1 } : saved
    if (changed) changes.push({ order, beforeRevision: saved?.version ?? null })
    for (const [key] of tekmetricMoney) {
      const cents = order.totals[key]
      if (cents !== undefined) sums[key] = (sums[key] ?? 0) + cents
    }
    if (assetId) matchedTotalSales += order.totals.totalSales
    const unmatched = assetId ? null : !vin ? 'missing_vin' : candidates.length > 1 ? 'ambiguous_vin' : 'unknown_vin'
    return { order, asset: match?.id === assetId ? match : null, unmatched }
  })
  // Exact file bytes and chosen links are reviewed together. Applying a review does
  // not invalidate its own fingerprint when a saved order is replayed.
  const fingerprint = sha256(canonicalJson({
    mapping: 'tekmetric-posted-history-v1', sourceDigest: capture.sourceDigest,
    vehicles: rows.map(({ order, unmatched }) => [order.id, order.vin, order.assetId, unmatched]),
  }))
  const preview = {
    fingerprint, shopId: capture.shopId, capturedAt: capture.capturedAt, sourceDigest: capture.sourceDigest,
    morePages: capture.morePages, rows, totals: sums, matchedTotalSales,
    matched: rows.filter(row => !row.unmatched).length,
    unmatched: rows.filter(row => row.unmatched).length,
  }
  return { grant, version: state.version, preview, changes }
}

export async function hasTekmetricHistory(db: Pick<import('../../modules/import-kit/src/d1/types').D1Database, 'prepare'>, assetId: string) {
  return !!await db.prepare("SELECT 1 FROM mallet_records WHERE kind='tekmetricOrder' AND json_extract(value,'$.assetId')=? LIMIT 1").bind(assetId).first()
}

/** Preview selects the current register and history without creating a draft or audit entry. */
export async function previewTekmetric(db: D1Database, actor: Actor, authority: Authority, raw: unknown) {
  return (await prepare(db, actor, authority, raw)).preview
}
export type TekmetricPreview = Awaited<ReturnType<typeof previewTekmetric>>

export async function applyTekmetric(db: D1Database, actor: Actor, authority: Authority, raw: unknown, fingerprint: unknown) {
  ownerPredicate(actor, authority)
  if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint))
    reject('TEKMETRIC_APPROVAL', 'Supply the review fingerprint from Preview Tekmetric history.', 400)
  for (let attempt = 0; attempt < 2; attempt++) {
    const { grant, version, preview, changes } = await prepare(db, actor, authority, raw)
    if (preview.fingerprint !== fingerprint)
      reject('TEKMETRIC_REVIEW_CHANGED', 'The file or vehicle matches changed. Preview the file again before applying.')
    const receipt = {
      fingerprint, orders: preview.rows.length, matched: preview.matched, unmatched: preview.unmatched,
      totals: preview.totals, added: changes.filter(change => change.beforeRevision === null).length,
      updated: changes.filter(change => change.beforeRevision !== null).length,
    }
    if (!changes.length) return receipt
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
