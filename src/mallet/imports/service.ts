import { resumeD1Import, applyD1ImportBatches, createD1ImportJob, planD1Import, readD1ImportJob, readD1ImportOriginals, rollbackD1Import, undoD1Import, type D1Database } from '../../modules/import-kit/src/d1/index.ts'
import { stored, boundary } from '../../modules/import-kit/src/d1/jobs.ts'
import { readAtomic } from '../../modules/import-kit/src/d1/database.ts'
import { guardErasedSources } from '../../modules/import-kit/src/d1/erasure-claims.ts'
import { canonicalJson, d1RequestContext, sha256, type ImportPlan, type Json, type TargetRow } from '../../modules/import-kit/src/d1/index.ts'
import { assetTargets } from './targets.ts'
import { authorize, destination, importContext, principalId } from './context.ts'
import { kitName, snapshotSource, sourceLinks } from './snapshots.ts'
import { mitchellBinding, mitchellFormat, mitchellLinks, mitchellName, mitchellSource } from './mitchell1.ts'
import { reject, type ApplyInput, type ImportActor, type ImportAuthority, type ImportJournal, type ImportPreview, type MoveInInput } from './types.ts'

const linksFor = (plan: ImportPlan) => plan.namespace === mitchellBinding.namespace ? mitchellLinks(plan) : sourceLinks(plan)
const operationKey = (plan: ImportPlan) => `mallet-move-in:${plan.fingerprint}`

function checkIdentifiers(entries: ImportPlan['entries'], native: TargetRow[]) {
  const byIdentifier = new Map(native.map(row => [String((row.value as Record<string, Json>).identifier).toLowerCase(), row.targetId]))
  for (const effect of entries.flatMap(entry => entry.effects)) {
    const identifier = String((effect.value as Record<string, Json>).identifier).toLowerCase()
    const existing = byIdentifier.get(identifier)
    if (existing !== undefined && existing !== effect.targetId)
      reject('IMPORT_DUPLICATE_IDENTIFIER', 'A vehicle on file already uses an imported identifier.')
  }
}

/** Reject known conflicts anywhere in a new CSV before any batch can write. */
async function checkMitchellReview(db: D1Database, plan: ImportPlan, native: TargetRow[]) {
  const existingJob = await db.prepare('SELECT id FROM ik_jobs WHERE destination=? AND principal_id=? AND operation_key=?')
    .bind(plan.destination, plan.principalId, operationKey(plan)).first()
  if (existingJob) return
  await guardErasedSources(plan, db)

  const sources = await db.prepare(`SELECT s.identity, s.source_hash, p.record_json
    FROM ik_sources s
    LEFT JOIN ik_provenance p ON p.source_identity=s.identity AND p.destination=? AND p.reversed=0
    WHERE s.identity IN (SELECT value FROM json_each(?))`)
    .bind(plan.destination, JSON.stringify(plan.entries.map(entry => entry.identity)))
    .all<{ identity: string; source_hash: string; record_json: string | null }>()
  const bySource = new Map(sources.results.map(source => [source.identity, source]))
  const byTarget = new Map(native.map(row => [row.targetId, row]))
  for (const entry of plan.entries) {
    const effect = entry.effects[0]
    if (!effect) continue
    const row = entry.source.location.row
    const source = bySource.get(entry.identity)
    const target = byTarget.get(effect.targetId)
    if (source && source.source_hash !== entry.source.payloadHash)
      reject('SOURCE_ID_CONTENT_CONFLICT', `CSV record ${row} differs from a previously imported vehicle. Review the earlier import and exclude the overlapping vehicle from this file.`)
    if (!source && target)
      reject('TARGET_REVISION_CONFLICT', `CSV record ${row} matches an existing workshop vehicle. This import cannot replace it.`)
    if (source) {
      const prior = source.record_json ? JSON.parse(source.record_json) : null
      if (!target || !prior || target.revision !== prior.appliedRevision || sha256(canonicalJson(target.value)) !== prior.valueHash)
        reject('NATIVE_EDIT_CONFLICT', `CSV record ${row} matches a vehicle that changed after import. Exclude it to preserve the workshop changes.`)
    }
  }
}

async function prepare(db: D1Database, actor: ImportActor, input: MoveInInput, authority: ImportAuthority) {
  await authorize(db, actor, authority)
  const mitchell = input?.format === mitchellFormat
  const { source, mapping } = mitchell ? mitchellSource(input.csvBase64) : snapshotSource(input)
  const context = d1RequestContext(importContext(db, actor, authority, mitchell ? mitchellBinding : undefined))
  const plan = await planD1Import(source, mapping, context)
  const native = await assetTargets.list(context.storage.database, context.destination)
  checkIdentifiers(plan.entries, native)
  if (mitchell) await checkMitchellReview(context.storage.database, plan, native)
  await authorize(context.storage.database, actor, authority)
  return { plan, context, name: mitchell ? mitchellName : kitName }
}

/** SELECT-only, including Base's current-authority fences. */
export async function preview(db: D1Database, actor: ImportActor, input: MoveInInput, authority: ImportAuthority): Promise<ImportPreview> {
  const { plan, name } = await prepare(db, actor, input, authority)
  return { name, fingerprint: plan.fingerprint, counts: plan.counts, diagnostics: plan.diagnostics, links: linksFor(plan), plan }
}

/** Repeat the identical approved payload to resume a bounded apply batch. */
export async function apply(db: D1Database, actor: ImportActor, input: ApplyInput, authority: ImportAuthority) {
  if (typeof input?.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(input.fingerprint))
    reject('IMPORT_APPROVAL', 'Supply the exact fingerprint reviewed in preview.', 400)
  const { plan, context } = await prepare(db, actor, input, authority)
  if (plan.fingerprint !== input.fingerprint) reject('IMPORT_REVIEW_CHANGED', 'The import file or snapshots changed. Preview and review the new fingerprint.')
  if (plan.diagnostics.some(item => item.severity === 'error')) reject('IMPORT_DIAGNOSTICS', 'Resolve the preview errors before applying.')
  context.reviewedFingerprint = input.fingerprint
  context.operationKey = operationKey(plan)
  const job = await createD1ImportJob(plan, context)
  return applyD1ImportBatches(job.id, context)
}

function jobId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(id)) reject('IMPORT_JOB_ID', 'Supply a valid import job ID.', 400)
}

async function jobContext(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority) {
  await authorize(db, actor, authority)
  jobId(id)
  const binding = await db.prepare('SELECT namespace, mapping_version AS mappingVersion FROM ik_jobs WHERE id=? AND destination=? AND principal_id=?')
    .bind(id, destination, principalId).first<{ namespace: string; mappingVersion: string }>()
  return importContext(db, actor, authority, binding ?? undefined)
}

/** Job, complete fingerprinted plan, mapped/source links and retained originals. */
export async function journal(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority): Promise<ImportJournal> {
  const context = d1RequestContext(await jobContext(db, actor, id, authority))
  const job = await readD1ImportJob(id, context)
  const retained = await stored(id, context)
  const originals = await readD1ImportOriginals(id, context)
  // One final snapshot fence binds the public job and the full plan returned
  // here across the independent custody reads above.
  if (job.fingerprint !== retained.job.fingerprint || job.fence !== retained.job.fence)
    reject('IMPORT_JOURNAL_CHANGED', 'The import changed while its journal was being read. Refresh it.')
  const batches = await db.prepare('SELECT action,position,end_position,fence FROM ik_batches WHERE job_id=? ORDER BY fence,position').bind(id).all()
  await readAtomic(context, boundary(retained.job, retained.plan))
  return { job, plan: retained.plan, originals, links: linksFor(retained.plan), batches: batches.results }
}

/** Strict reversal: native edits, including a later booking, block removal. */
export async function undo(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority) {
  return undoD1Import(id, await jobContext(db, actor, id, authority))
}

export async function rollback(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority) {
  const context = await jobContext(db, actor, id, authority)
  return rollbackD1Import(id, context)
}

/** Continue from retained custody without re-uploading the source. */
export async function resume(db:D1Database, actor:ImportActor, id:string, authority:ImportAuthority) {
  const context = await jobContext(db, actor, id, authority)
  if (context.namespace === mitchellBinding.namespace) {
    const { job, plan } = await stored(id, context, 'apply')
    if (['queued', 'applying', 'failed'].includes(job.state)) {
      const native = await assetTargets.list(db, context.destination)
      await authorize(db, actor, authority)
      checkIdentifiers(plan.entries.slice(job.checkpoint), native)
    }
  }
  return resumeD1Import(id, context)
}
