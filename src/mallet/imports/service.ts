import { resumeD1Import, applyD1ImportBatches, createD1ImportJob, planD1Import, readD1ImportJob, readD1ImportOriginals, rollbackD1Import, undoD1Import, type D1Database } from '../../modules/import-kit/src/d1/index.ts'
import { stored, boundary } from '../../modules/import-kit/src/d1/jobs.ts'
import { readAtomic } from '../../modules/import-kit/src/d1/database.ts'
import { guardErasedSources } from '../../modules/import-kit/src/d1/erasure-claims.ts'
import { canonicalJson, d1RequestContext, sha256, type ImportPlan, type Json, type TargetRow } from '../../modules/import-kit/src/d1/index.ts'
import { assetTargets } from './targets.ts'
import { authorize, importContext, principalId } from './context.ts'
import { tekmetric, tekmetricCustomers, tekmetricVehicles } from './sources.ts'
import { registerCustody, registerSource } from './tekmetric-register'
import { pageReceipt, type Page } from './tekmetric-page'
import { tekmetricSource } from './tekmetric.ts'
import { kitName, snapshotSource, sourceLinks } from './snapshots.ts'
import { shopmonkey, shopmonkeySource } from './shopmonkey.ts'
import { mitchellBinding, mitchellFormat, mitchellLinks, mitchellName, mitchellSource } from './mitchell1.ts'
import { reject, type ApplyInput, type ImportActor, type ImportAuthority, type ImportJournal, type ImportPreview, type MoveInInput } from './types.ts'

type WorkbookInput = { shopmonkeyWorkbook: unknown }
function isWorkbookInput(input: MoveInInput | WorkbookInput): input is WorkbookInput {
  return input && typeof input === 'object' && 'shopmonkeyWorkbook' in input
}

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
  const { results } = await db.prepare(`SELECT json_extract(x.value,'$.identity') AS identity, json_extract(x.value,'$.kind') AS kind,
    json_extract(x.value,'$.id') AS id, s.source_hash,
    r.value, m.import_revision, json_extract(p.record_json,'$.appliedRevision') AS applied_revision
    FROM json_each(?) x
    LEFT JOIN ik_sources s ON s.identity=json_extract(x.value,'$.identity')
    LEFT JOIN mallet_records r ON r.kind=json_extract(x.value,'$.kind') AND r.id=json_extract(x.value,'$.id')
    LEFT JOIN mallet_import_revisions m ON m.kind=r.kind AND m.id=r.id AND m.native_revision=r.revision
    LEFT JOIN ik_provenance p ON p.source_identity=s.identity AND p.destination=?
      AND p.target_kind=r.kind AND p.target_id=r.id AND p.reversed=0`)
    .bind(JSON.stringify(entries),plan.destination)
    .all<{ identity: string; kind: string; id: string; source_hash: string | null; value: string | null; import_revision: string | null; applied_revision: string | null }>()
  const observations = new Map<string, typeof results>()
  for (const row of results) {
    const list = observations.get(row.identity) ?? []
    list.push(row)
    observations.set(row.identity, list)
  }
  let reused = 0
  for (const entry of plan.entries) {
    const rows = observations.get(entry.identity) ?? []
    const line = entry.source.location.row
    const csv = plan.namespace === tekmetric.namespace
    const label = csv ? `CSV line ${line}` : `Source row ${line}`
    const conflict = csv ? 'IMPORT_CSV_NATIVE_CONFLICT' : 'TEKMETRIC_NATIVE_CONFLICT'
    for (const row of rows) {
      if (row.source_hash !== null && row.source_hash !== entry.source.payloadHash)
        reject(csv ? 'IMPORT_CSV_EXISTING' : 'TEKMETRIC_SOURCE_CHANGED', `${label} differs from a previously imported source ID. Review that record in Mallet.`)
      if (row.source_hash !== null) {
        if (row.value === null || row.import_revision === null || row.import_revision !== row.applied_revision ||
            !entry.effects.some(effect => effect.targetKind === row.kind && effect.targetId === row.id &&
              canonicalJson(JSON.parse(row.value!)) === canonicalJson(effect.value)))
          reject(conflict, `The record from ${label} changed in Mallet. Review it before importing again.`)
      } else if (row.value !== null) {
        reject(conflict, `${label} conflicts with a record already in Mallet.`)
      }
    }
    if (['customer','customers'].includes(entry.source.kind) && rows.some(row => row.source_hash !== null)) reused++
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
    .bind(plan.destination, plan.principalId, operationKey(plan.fingerprint)).first()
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

async function prepare(db: D1Database, actor: ImportActor, input: MoveInInput | WorkbookInput, authority: ImportAuthority) {
  await authorize(db, actor, authority)
  const isWorkbook = isWorkbookInput(input)
  const mitchell = !isWorkbook && input?.format === mitchellFormat
  const importer = isWorkbook ? undefined : input?.source
  if (importer !== undefined && importer !== 'repairshopr' && importer !== 'tekmetric')
    reject('IMPORT_SOURCE', 'Choose RepairShopr or Tekmetric.', 400)
  const {source, mapping, reviewNotes} = isWorkbook
    ? {...shopmonkeySource(input.shopmonkeyWorkbook), reviewNotes: []}
    : input?.format === mitchellFormat ? {...mitchellSource(input.csvBase64), reviewNotes: []}
    : input?.source === 'tekmetric' ? tekmetricSource(input) : {...snapshotSource(input), reviewNotes: []}
  const binding = importContext(db, actor, authority, importer === 'tekmetric' ? importer : undefined)
  if (isWorkbook) {
    binding.namespace = shopmonkey.namespace
    binding.mappingVersion = shopmonkey.mappingVersion
  }
  if (mitchell) Object.assign(binding, mitchellBinding)
  const context = d1RequestContext(binding)
  const plan = await planD1Import(source, mapping, context)
  const notes = isWorkbook ? await reviewShopmonkey(context.storage.database, plan)
    : importer === 'tekmetric' ? [...reviewNotes, ...await reviewTekmetric(context.storage.database, plan)] : []
  if (importer !== 'tekmetric') {
    const native = await assetTargets.list(context.storage.database, context.destination)
    checkIdentifiers(plan.entries, native)
    if (mitchell) await checkMitchellReview(context.storage.database, plan, native)
  }
  await authorize(context.storage.database, actor, authority)
  return { plan, context, name: isWorkbook ? shopmonkey.name : mitchell ? mitchellName : importer === 'tekmetric' ? tekmetric.name : kitName, notes }
}

function links(plan: ImportPreview['plan']) {
  // The workbook identifies the customer by name on the vehicle row.
  return plan.namespace === shopmonkey.namespace ? [] : plan.namespace === mitchellBinding.namespace ? mitchellLinks(plan) : sourceLinks(plan)
}

/** SELECT-only, including Base's current-authority fences. */
export async function preview(db: D1Database, actor: ImportActor, input: MoveInInput | WorkbookInput, authority: ImportAuthority): Promise<ImportPreview> {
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

export async function importTekmetricRegister(db: globalThis.D1Database, actor: ImportActor, authority: ImportAuthority, page: Page, approval?: {fingerprint: unknown}) {
  await authorize(db, actor, authority)
  const custody = registerCustody(page)
  if (!await db.prepare(`SELECT 1 WHERE ${custody.sql}`).bind(...custody.params).first())
    reject('TEKMETRIC_SOURCE_WITHDRAWN', 'This page contains an erased customer or vehicle.')
  const guarded = {sql: `(${authority.sql}) AND (${custody.sql})`, params: [...authority.params, ...custody.params]}
  const { binding, source, mapping, rejected, notes } = await registerSource(db, page)
  const result = pageReceipt(page, source.records.filter(row => row.kind === page.kind).length, rejected, notes)
  const settings = importContext(db, actor, guarded, page.kind === 'customers' ? 'tekmetric' : undefined)
  const context = d1RequestContext(Object.assign(settings, binding))
  const plan = source.records.length ? await planD1Import(source, mapping, context) : null
  const diagnostics = plan ? [...plan.diagnostics, ...await reviewTekmetric(db, plan)] : []
  const fingerprint = sha256(canonicalJson({ ...result, plan: plan?.fingerprint ?? null }))
  await authorize(db, actor, authority)
  const mappedIds = (entries: ImportPlan['entries']) => entries.filter(entry => entry.source.kind === page.kind)
    .map(entry => Number(entry.source.sourceId.split(':')[1]))
  const reviewedIds = mappedIds(plan?.entries ?? [])
  if (!approval) return { ...result, fingerprint, diagnostics, mappedIds: reviewedIds, job: null }
  if (approval.fingerprint !== fingerprint)
    reject('TEKMETRIC_REVIEW_CHANGED', 'The file or native mappings changed. Preview it again before applying.')
  if (!plan) return { ...result, fingerprint, diagnostics, carriedIds: [], job: null }
  if (diagnostics.some(item => item.severity === 'error'))
    reject('IMPORT_DIAGNOSTICS', 'Resolve the preview errors before applying.')
  context.reviewedFingerprint = plan.fingerprint
  context.operationKey = operationKey(plan.fingerprint)
  const started = await createD1ImportJob(plan, context)
  const job = await applyD1ImportBatches(started.id, context)
  if (!['queued','applying','completed'].includes(job.state))
    reject('TEKMETRIC_JOB_INCOMPLETE', `Import job ${job.id} is ${job.state}. Inspect its journal before retrying.`)
  const carriedIds = mappedIds(plan.entries.slice(0, job.checkpoint))
  return { ...result, counts: { ...result.counts, carried: carriedIds.length, pending: reviewedIds.length - carriedIds.length },
    fingerprint, diagnostics, carriedIds, job }
}

function jobId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(id)) reject('IMPORT_JOB_ID', 'Supply a valid import job ID.', 400)
}

async function jobContext(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority) {
  const row = await db.prepare('SELECT destination,namespace,mapping_version FROM ik_jobs WHERE id=? AND principal_id=?')
    .bind(id, principalId).first<{ destination: string; namespace: string; mapping_version: string }>()
  // Bind a known importer from the local job. Kit independently checks the
  // exact destination, mapping and role principal before returning custody.
  const apiBinding = [tekmetricCustomers, tekmetricVehicles].find(binding =>
    row?.destination === binding.destination && row.namespace === binding.namespace)
  if (apiBinding && actor.role !== 'owner') reject('FORBIDDEN', 'Only the owner can access this Tekmetric import job.', 403)
  const isTekmetric = row?.destination === tekmetric.destination && (apiBinding === tekmetricCustomers ||
    row.namespace === tekmetric.namespace && row.mapping_version === tekmetric.mappingVersion)
  const context = importContext(db, actor, authority, isTekmetric ? tekmetric.source : undefined)
  if (row?.destination === context.destination && row.namespace === shopmonkey.namespace && row.mapping_version === shopmonkey.mappingVersion) {
    context.namespace = shopmonkey.namespace
    context.mappingVersion = shopmonkey.mappingVersion
  }
  if (row?.destination === context.destination && row.namespace === mitchellBinding.namespace && row.mapping_version === mitchellBinding.mappingVersion) Object.assign(context, mitchellBinding)
  if (row && apiBinding && (row.mapping_version === apiBinding.mappingVersion ||
      (apiBinding === tekmetricCustomers && row.mapping_version === 'tekmetric-api-customers-v1')))
    Object.assign(context, apiBinding, { mappingVersion: row.mapping_version })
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
  const context = await jobContext(db, actor, id, authority)
  const retained = await db.prepare(`SELECT 1 FROM ik_provenance p JOIN mallet_records o
    ON o.kind='tekmetricOrder' AND json_extract(o.value,'$.assetId')=p.target_id
    WHERE p.job_id=? AND p.target_kind='asset' AND p.reversed=0 LIMIT 1`).bind(id).first()
  if (retained) reject('TEKMETRIC_ASSET_IN_USE', 'An imported vehicle now has Tekmetric repair history and must be kept.')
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

export async function rollback(db: D1Database, actor: ImportActor, id: string, authority: ImportAuthority) {
  await authorize(db, actor, authority)
  jobId(id)
  const context = await jobContext(db, actor, id, authority)
  if (context.destination === tekmetric.destination) reject('IMPORT_ROLLBACK', 'Use the customer import journal to continue or undo the import.')
  return rollbackD1Import(id, context)
}

/** Continue from retained custody without re-uploading the source. */
export async function resume(db:D1Database, actor:ImportActor, id:string, authority:ImportAuthority) {
  await authorize(db, actor, authority)
  jobId(id)
  const context = await jobContext(db, actor, id, authority)
  if (context.destination === tekmetric.destination) return applyD1ImportBatches(id, context)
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
