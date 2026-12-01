import { resumeD1Import, applyD1ImportBatches, createD1ImportJob, planD1Import, readD1ImportJob, readD1ImportOriginals, undoD1Import, type D1Database } from '../../modules/import-kit/src/d1/index.ts'
import { stored, boundary } from '../../modules/import-kit/src/d1/jobs.ts'
import { readAtomic } from '../../modules/import-kit/src/d1/database.ts'
import { canonicalJson, d1RequestContext, sha256, type ImportPlan, type Json } from '../../modules/import-kit/src/d1/index.ts'
import { assetTargets } from './targets.ts'
import { authorize, importContext } from './context.ts'
import { tekmetric } from './sources.ts'
import { tekmetricSource } from './tekmetric.ts'
import { kitName, snapshotSource, sourceLinks } from './snapshots.ts'
import { reject, type ApplyInput, type ImportActor, type ImportAuthority, type ImportJournal, type ImportPreview, type ImportInput } from './types.ts'

const operationKey = (fingerprint: string) => `mallet-move-in:${fingerprint}`

async function reviewTekmetric(db: D1Database, plan: ImportPlan): Promise<ImportPreview['diagnostics']> {
  // A replay retains its original job even after native edits.
  const existing = await db.prepare('SELECT state FROM ik_jobs WHERE destination=? AND principal_id=? AND operation_key=?')
    .bind(plan.destination, plan.principalId, operationKey(plan.fingerprint)).first<{ state: string }>()
  if (existing) return [{
    severity: 'warning', code: 'EXISTING_JOB',
    message: `This exact file already has an import job (${existing.state}). Applying it will create no second job.`,
  }]

  const entries = plan.entries.flatMap(entry => entry.effects.map(effect => ({
    identity: entry.identity, kind: effect.targetKind, id: effect.targetId,
  })))
  const { results } = await db.prepare(`SELECT json_extract(x.value,'$.identity') AS identity, s.source_hash,
    r.value, m.import_revision, json_extract(p.record_json,'$.appliedRevision') AS applied_revision
    FROM json_each(?) x
    LEFT JOIN ik_sources s ON s.identity=json_extract(x.value,'$.identity')
    LEFT JOIN mallet_records r ON r.kind=json_extract(x.value,'$.kind') AND r.id=json_extract(x.value,'$.id')
    LEFT JOIN mallet_import_revisions m ON m.kind=r.kind AND m.id=r.id AND m.native_revision=r.revision
    LEFT JOIN ik_provenance p ON p.source_identity=s.identity AND p.destination=?
      AND p.target_kind=r.kind AND p.target_id=r.id AND p.reversed=0`)
    .bind(JSON.stringify(entries),plan.destination)
    .all<{ identity: string; source_hash: string | null; value: string | null; import_revision: string | null; applied_revision: string | null }>()
  const native = new Map(results.map(row => [row.identity,row]))
  let reused = 0
  for (const entry of plan.entries) {
    const row = native.get(entry.identity)
    if (!row) continue
    const line = entry.source.location.row
    if (row.source_hash !== null && row.source_hash !== entry.source.payloadHash)
      reject('IMPORT_CSV_EXISTING', `CSV line ${line} differs from a previously imported customer ID. Review the customer in Mallet before importing again.`)
    if (row.source_hash !== null) {
      if (row.value === null || row.import_revision === null || row.import_revision !== row.applied_revision
        || canonicalJson(JSON.parse(row.value)) !== canonicalJson(entry.effects[0].value))
        reject('IMPORT_CSV_NATIVE_CONFLICT', `The customer or contact from CSV line ${line} has changed in Mallet. Leave that row out of this new import and review the record in Mallet.`)
      if (entry.source.kind === 'customer') reused++
    } else if (row.value !== null) {
      reject('IMPORT_CSV_NATIVE_CONFLICT', `CSV line ${line} conflicts with a customer or contact already in Mallet.`)
    }
  }
  const notes: ImportPreview['diagnostics'] = []
  if (reused) notes.push({
    severity: 'warning', code: 'REUSED_CUSTOMERS',
    message: `${reused} customer row(s) match an earlier import and will reuse the existing accounts and contacts.`,
  })
  if (plan.entries.some(entry => entry.source.sourceId.startsWith('row:'))) notes.push({
    severity: 'warning', code: 'MISSING_CUSTOMER_IDS',
    message: 'Some CSV rows lack a source customer ID. Identical rows are reused. Changed rows can create additional accounts, so review them against the customer register.',
  })
  return notes
}

async function prepare(db: D1Database, actor: ImportActor, input: ImportInput, authority: ImportAuthority) {
  await authorize(db, actor, authority)
  const importer = input?.source
  if (importer !== undefined && importer !== 'repairshopr' && importer !== 'tekmetric')
    reject('IMPORT_SOURCE', 'Choose RepairShopr or Tekmetric.', 400)
  const { source, mapping, reviewNotes } = input?.source === 'tekmetric'
    ? tekmetricSource(input) : { ...snapshotSource(input), reviewNotes: [] }
  const context = d1RequestContext(importContext(db, actor, authority, importer === 'tekmetric' ? importer : undefined))
  const plan = await planD1Import(source, mapping, context)
  const notes = importer === 'tekmetric' ? [...reviewNotes, ...await reviewTekmetric(context.storage.database,plan)] : []
  if (importer !== 'tekmetric') {
    const native = await assetTargets.list(context.storage.database, context.destination)
    for (const effect of plan.entries.flatMap(entry => entry.effects)) {
      const identifier = String((effect.value as Record<string, Json>).identifier).toLowerCase()
      if (native.some(row => row.targetId !== effect.targetId && String((row.value as Record<string, Json>).identifier).toLowerCase() === identifier))
        reject('IMPORT_DUPLICATE_IDENTIFIER', 'A vehicle on file already uses an imported plate or VIN.')
    }
  }
  await authorize(context.storage.database, actor, authority)
  return { plan, context, notes }
}

/** SELECT-only, including Base's current-authority fences. */
export async function preview(db: D1Database, actor: ImportActor, input: ImportInput, authority: ImportAuthority): Promise<ImportPreview> {
  const { plan, notes } = await prepare(db, actor, input, authority)
  return { name: input.source === tekmetric.source ? tekmetric.name : kitName, fingerprint: plan.fingerprint, counts: plan.counts, diagnostics: [...plan.diagnostics,...notes], links: sourceLinks(plan), plan }
}

/** Repeat the identical approved payload to resume a bounded apply batch. */
export async function apply(db: D1Database, actor: ImportActor, input: ApplyInput, authority: ImportAuthority) {
  if (typeof input?.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(input.fingerprint))
    reject('IMPORT_APPROVAL', 'Supply the exact fingerprint reviewed in preview.', 400)
  const { plan, context } = await prepare(db, actor, input, authority)
  if (plan.fingerprint !== input.fingerprint) reject('IMPORT_REVIEW_CHANGED', 'The source files changed. Preview and review the new fingerprint.')
  if (plan.diagnostics.some(item => item.severity === 'error')) reject('IMPORT_DIAGNOSTICS', 'Resolve the preview errors before applying.')
  context.reviewedFingerprint = input.fingerprint
  context.operationKey = operationKey(input.fingerprint)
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
