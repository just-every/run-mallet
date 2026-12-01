import { resumeD1Import, applyD1ImportBatches, createD1ImportJob, planD1Import, readD1ImportJob, readD1ImportOriginals, undoD1Import, type D1Database } from '../../modules/import-kit/src/d1/index.ts'
import { stored, boundary } from '../../modules/import-kit/src/d1/jobs.ts'
import { readAtomic } from '../../modules/import-kit/src/d1/database.ts'
import { canonicalJson, d1RequestContext, sha256, type Json } from '../../modules/import-kit/src/d1/index.ts'
import { assetTargets } from './targets.ts'
import { authorize, importContext } from './context.ts'
import { tekmetric } from './sources.ts'
import { tekmetricSource } from './tekmetric.ts'
import { kitName, snapshotSource, sourceLinks } from './snapshots.ts'
import { reject, type ApplyInput, type ImportActor, type ImportAuthority, type ImportJournal, type ImportPreview, type ImportInput } from './types.ts'

async function prepare(db: D1Database, actor: ImportActor, input: ImportInput, authority: ImportAuthority) {
  await authorize(db, actor, authority)
  const importer = input?.source
  if (importer !== undefined && importer !== 'repairshopr' && importer !== 'tekmetric')
    reject('IMPORT_SOURCE', 'Choose RepairShopr or Tekmetric.', 400)
  const { source, mapping } = input?.source === 'tekmetric' ? tekmetricSource(input) : snapshotSource(input)
  const context = d1RequestContext(importContext(db, actor, authority, importer === 'tekmetric' ? importer : undefined))
  const plan = await planD1Import(source, mapping, context)
  if (importer === 'tekmetric') {
    // Flag a known changed source identity before any bounded batch can write.
    const identities = JSON.stringify(plan.entries.map(entry => entry.identity))
    const { results } = await db.prepare('SELECT identity,source_hash FROM ik_sources WHERE identity IN (SELECT value FROM json_each(?))')
      .bind(identities).all<{ identity: string; source_hash: string }>()
    const prior = new Map(results.map(row => [row.identity, row.source_hash]))
    const changed = plan.entries.find(entry => prior.has(entry.identity) && prior.get(entry.identity) !== entry.source.payloadHash)
    if (changed) reject('IMPORT_CSV_EXISTING', `CSV line ${changed.source.location.row} differs from a previously imported customer ID. Review the customer in Mallet before importing again.`)
  } else {
    const native = await assetTargets.list(context.storage.database, context.destination)
    for (const effect of plan.entries.flatMap(entry => entry.effects)) {
      const identifier = String((effect.value as Record<string, Json>).identifier).toLowerCase()
      if (native.some(row => row.targetId !== effect.targetId && String((row.value as Record<string, Json>).identifier).toLowerCase() === identifier))
        reject('IMPORT_DUPLICATE_IDENTIFIER', 'A vehicle on file already uses an imported plate or VIN.')
    }
  }
  await authorize(context.storage.database, actor, authority)
  return { plan, context }
}

/** SELECT-only, including Base's current-authority fences. */
export async function preview(db: D1Database, actor: ImportActor, input: ImportInput, authority: ImportAuthority): Promise<ImportPreview> {
  const { plan } = await prepare(db, actor, input, authority)
  return { name: input.source === tekmetric.source ? tekmetric.name : kitName, fingerprint: plan.fingerprint, counts: plan.counts, diagnostics: plan.diagnostics, links: sourceLinks(plan), plan }
}

/** Repeat the identical approved payload to resume a bounded apply batch. */
export async function apply(db: D1Database, actor: ImportActor, input: ApplyInput, authority: ImportAuthority) {
  if (typeof input?.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(input.fingerprint))
    reject('IMPORT_APPROVAL', 'Supply the exact fingerprint reviewed in preview.', 400)
  const { plan, context } = await prepare(db, actor, input, authority)
  if (plan.fingerprint !== input.fingerprint) reject('IMPORT_REVIEW_CHANGED', 'The source files changed. Preview and review the new fingerprint.')
  if (plan.diagnostics.some(item => item.severity === 'error')) reject('IMPORT_DIAGNOSTICS', 'Resolve the preview errors before applying.')
  context.reviewedFingerprint = input.fingerprint
  context.operationKey = `mallet-move-in:${input.fingerprint}`
  const job = await createD1ImportJob(plan, context)
  return applyD1ImportBatches(job.id, context)
}

function jobId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(id)) reject('IMPORT_JOB_ID', 'Supply a valid import job ID.', 400)
}

async function jobContext(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority) {
  const row = await db.prepare('SELECT destination,namespace,mapping_version FROM ik_jobs WHERE id=?')
    .bind(id).first<{ destination: string; namespace: string; mapping_version: string }>()
  // Bind a known importer from the local job. Kit independently checks the
  // exact destination, mapping and role principal before returning custody.
  const isTekmetric = row?.destination === tekmetric.destination
    && row.namespace === tekmetric.namespace && row.mapping_version === tekmetric.mappingVersion
  return importContext(db, actor, authority, isTekmetric ? tekmetric.source : undefined)
}

/** Job, complete fingerprinted plan, mapped/source links and retained originals. */
export async function journal(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority): Promise<ImportJournal> {
  await authorize(db, actor, authority)
  jobId(id)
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
  return { job, plan: retained.plan, originals, links: sourceLinks(retained.plan), batches: batches.results }
}

/** Strict reversal: native edits, including a later booking, block removal. */
export async function undo(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority) {
  await authorize(db, actor, authority)
  jobId(id)
  const context = await jobContext(db, actor, id, authority)
  if (context.destination !== tekmetric.destination) return undoD1Import(id, context)

  // Refuse live references across the entire job before taking any reversal
  // step. The target adapter repeats the guard inside each deletion batch.
  const used = await db.prepare(`WITH imported AS (
    SELECT target_kind AS kind,target_id AS id FROM ik_provenance
    WHERE job_id=? AND destination=? AND reversed=0
  )
  SELECT 1 FROM mallet_records r,json_tree(r.value) ref JOIN imported t ON ref.atom=t.id
  WHERE r.kind NOT IN ('audit','event') AND NOT EXISTS(SELECT 1 FROM imported i WHERE i.kind=r.kind AND i.id=r.id)
  UNION ALL SELECT 1 FROM mallet_portal_tokens p JOIN imported t ON t.id=p.account_id OR t.id=p.contact_id
  LIMIT 1`).bind(id,tekmetric.destination).first()
  if (used) reject('IMPORT_CUSTOMER_IN_USE', 'A customer or contact in this import is already in use. The import could not be undone.')
  // Check the whole remaining job before starting reversal. Kit still matches
  // the exact native rows again when deleting each batch.
  const { results } = await db.prepare(`SELECT r.value,m.import_revision,p.record_json
    FROM ik_provenance p
    LEFT JOIN mallet_records r ON r.kind=p.target_kind AND r.id=p.target_id
    LEFT JOIN mallet_import_revisions m ON m.kind=r.kind AND m.id=r.id AND m.native_revision=r.revision
    WHERE p.job_id=? AND p.destination=? AND p.reversed=0`).bind(id,tekmetric.destination)
    .all<{ value: string | null; import_revision: string | null; record_json: string }>()
  for (const row of results) {
    const { appliedRevision, valueHash } = JSON.parse(row.record_json)
    if (row.value === null || row.import_revision !== appliedRevision || sha256(canonicalJson(JSON.parse(row.value))) !== valueHash)
      reject('NATIVE_EDIT_CONFLICT', 'A customer or contact in this import has changed. The import could not be undone.')
  }
  try { return await undoD1Import(id, context) }
  catch (error) {
    if (error instanceof Error && error.message.includes('IMPORT_ATOMIC_GUARD'))
      reject('IMPORT_UNDO_CHANGED', 'The records or their references changed during undo. Open the import journal again.')
    throw error
  }
}

/** Continue from retained custody without re-uploading snapshots. */
export async function resume(db:D1Database, actor:ImportActor, id:string, authority:ImportAuthority) {
 await authorize(db,actor,authority);jobId(id)
 const context=await jobContext(db,actor,id,authority)
 // The Tekmetric resume door only applies. Every reversal goes through undo's
 // complete-job checks, including after a partial undo.
 return context.destination===tekmetric.destination?applyD1ImportBatches(id,context):resumeD1Import(id,context)
}
