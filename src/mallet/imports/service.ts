import { resumeD1Import, applyD1ImportBatches, createD1ImportJob, planD1Import, readD1ImportJob, readD1ImportOriginals, undoD1Import, type D1Database } from '../../modules/import-kit/src/d1/index.ts'
import { stored, boundary } from '../../modules/import-kit/src/d1/jobs.ts'
import { readAtomic } from '../../modules/import-kit/src/d1/database.ts'
import { canonicalJson, d1RequestContext, sha256, type ImportPlan, type Json } from '../../modules/import-kit/src/d1/index.ts'
import { assetTargets } from './targets.ts'
import { authorize, importContext } from './context.ts'
import { kitName, snapshotSource, sourceLinks } from './snapshots.ts'
import { shopmonkey, shopmonkeySource } from './shopmonkey.ts'
import { reject, type ApplyInput, type ImportActor, type ImportAuthority, type ImportJournal, type ImportPreview, type SnapshotInput } from './types.ts'

type WorkbookInput = { shopmonkeyWorkbook: unknown }
const operationKey = (fingerprint: string) => `mallet-move-in:${fingerprint}`

async function reviewShopmonkey(db: D1Database, plan: ImportPlan): Promise<ImportPreview['diagnostics']> {
  const job = await db.prepare('SELECT state FROM ik_jobs WHERE destination=? AND principal_id=? AND operation_key=?')
    .bind(plan.destination, plan.principalId, operationKey(plan.fingerprint)).first<{state: string}>()
  if (job) {
    if (['undoing', 'undone', 'rolling_back', 'rolled_back'].includes(job.state))
      return [{ severity: 'error', code: 'SHOPMONKEY_JOB_REVERSAL', message: 'This exact workbook has a reversed or reversing import job. Review the existing job in the journal.' }]
    return [{ severity: 'warning', code: 'SHOPMONKEY_EXISTING_JOB', message: `This exact workbook has an import job (${job.state}). Reapplying it creates no second job.` }]
  }
  const { results: prior } = await db.prepare(`SELECT s.identity,s.source_hash,s.effects_hash,s.mapping_version,
      r.value,m.import_revision,json_extract(p.record_json,'$.appliedRevision') AS applied_revision
    FROM json_each(?) incoming JOIN ik_sources s ON s.identity=incoming.value
    LEFT JOIN ik_provenance p ON p.source_identity=s.identity AND p.destination=? AND p.reversed=0
    LEFT JOIN mallet_records r ON r.kind=p.target_kind AND r.id=p.target_id
    LEFT JOIN mallet_import_revisions m ON m.kind=r.kind AND m.id=r.id AND m.native_revision=r.revision`)
    .bind(JSON.stringify(plan.entries.map(entry => entry.identity)), plan.destination)
    .all<{identity: string; source_hash: string; effects_hash: string; mapping_version: string; value: string | null; import_revision: string | null; applied_revision: string | null}>()
  const claimed = new Map(prior.map(row => [row.identity, row]))
  for (const entry of plan.entries) {
    const before = claimed.get(entry.identity)
    if (!before) continue
    if (before.source_hash !== entry.source.payloadHash || before.effects_hash !== sha256(canonicalJson(entry.effects)) || before.mapping_version !== plan.mappingVersion)
      reject('SHOPMONKEY_SOURCE_CONFLICT', `Row ${entry.source.location.row} differs from a vehicle in an earlier import. Review the existing vehicle and exclude that row before applying.`)
    if (before.value === null || before.import_revision === null || before.import_revision !== before.applied_revision ||
        canonicalJson(JSON.parse(before.value)) !== canonicalJson(entry.effects[0].value))
      reject('SHOPMONKEY_NATIVE_CONFLICT', `The vehicle in row ${entry.source.location.row} has changed in Mallet. Review the existing vehicle and exclude that row before applying.`)
  }
  return claimed.size ? [{ severity: 'warning', code: 'SHOPMONKEY_REUSED', message: `Reuses ${claimed.size} vehicle registrations from earlier imports.` }] : []
}

async function prepare(db: D1Database, actor: ImportActor, input: SnapshotInput | WorkbookInput, authority: ImportAuthority) {
  await authorize(db, actor, authority)
  const context = importContext(db, actor, authority)
  const isWorkbook = input && typeof input === 'object' && 'shopmonkeyWorkbook' in input
  if (isWorkbook) {
    context.namespace = shopmonkey.namespace
    context.mappingVersion = shopmonkey.mappingVersion
  }
  const { source, mapping } = isWorkbook ? shopmonkeySource(input.shopmonkeyWorkbook) : snapshotSource(input)
  const requestContext = d1RequestContext(context)
  const plan = await planD1Import(source, mapping, requestContext)
  const notes = isWorkbook ? await reviewShopmonkey(requestContext.storage.database, plan) : []
  const native = await assetTargets.list(requestContext.storage.database, requestContext.destination)
  for (const effect of plan.entries.flatMap(entry => entry.effects)) {
    const identifier = String((effect.value as Record<string, Json>).identifier).toLowerCase()
    if (native.some(row => row.targetId !== effect.targetId && String((row.value as Record<string, Json>).identifier).toLowerCase() === identifier))
      reject('IMPORT_DUPLICATE_IDENTIFIER', 'A vehicle on file already uses an imported plate or VIN.')
  }
  await authorize(requestContext.storage.database, actor, authority)
  return { plan, context: requestContext, name: isWorkbook ? shopmonkey.name : kitName, notes }
}

function links(plan: ImportPreview['plan']) {
  // The workbook identifies the customer by name on the vehicle row.
  return plan.namespace === shopmonkey.namespace ? [] : sourceLinks(plan)
}

/** SELECT-only, including Base's current-authority fences. */
export async function preview(db: D1Database, actor: ImportActor, input: SnapshotInput | WorkbookInput, authority: ImportAuthority): Promise<ImportPreview> {
  const { plan, name, notes } = await prepare(db, actor, input, authority)
  return { name, fingerprint: plan.fingerprint, counts: plan.counts, diagnostics: [...plan.diagnostics, ...notes], links: links(plan), plan }
}

/** Repeat the identical approved payload to resume a bounded apply batch. */
export async function apply(db: D1Database, actor: ImportActor, input: ApplyInput | (WorkbookInput & { fingerprint: string }), authority: ImportAuthority) {
  if (typeof input?.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(input.fingerprint))
    reject('IMPORT_APPROVAL', 'Supply the exact fingerprint reviewed in preview.', 400)
  const { plan, context, notes } = await prepare(db, actor, input, authority)
  if (plan.fingerprint !== input.fingerprint) reject('IMPORT_REVIEW_CHANGED', 'The input changed. Preview and review the new fingerprint.')
  if (plan.diagnostics.some(item => item.severity === 'error')) reject('IMPORT_DIAGNOSTICS', 'Resolve the preview errors before applying.')
  const refusal = notes.find(item => item.severity === 'error')
  if (refusal) reject(refusal.code, refusal.message)
  if (plan.namespace === shopmonkey.namespace && !plan.counts.effects) reject('IMPORT_EMPTY', 'There are no vehicles to apply. Review the skipped rows and export again.', 400)
  context.reviewedFingerprint = input.fingerprint
  context.operationKey = operationKey(input.fingerprint)
  const job = await createD1ImportJob(plan, context)
  return applyD1ImportBatches(job.id, context)
}

function jobId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(id)) reject('IMPORT_JOB_ID', 'Supply a valid import job ID.', 400)
}

async function jobContext(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority) {
  const context = importContext(db, actor, authority)
  const binding = await db.prepare('SELECT namespace,mapping_version FROM ik_jobs WHERE id=? AND destination=?')
    .bind(id, context.destination).first<{ namespace: string; mapping_version: string }>()
  if (binding?.namespace === shopmonkey.namespace && binding.mapping_version === shopmonkey.mappingVersion) {
    context.namespace = shopmonkey.namespace
    context.mappingVersion = shopmonkey.mappingVersion
  }
  return context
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
  return { job, plan: retained.plan, originals, links: links(retained.plan), batches: batches.results }
}

/** Strict reversal: native edits, including a later booking, block removal. */
export async function undo(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority) {
  await authorize(db, actor, authority)
  jobId(id)
  return undoD1Import(id, await jobContext(db, actor, id, authority))
}

/** Continue from retained custody without re-uploading snapshots. */
export async function resume(db:D1Database, actor:ImportActor, id:string, authority:ImportAuthority) {
 await authorize(db,actor,authority);jobId(id)
 return resumeD1Import(id,await jobContext(db,actor,id,authority))
}
