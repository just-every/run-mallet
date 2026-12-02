import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index.ts'
import type { Actor, Authority } from '../auth'
import { authorize } from './context'
import { applyTekmetric, previewTekmetric } from './tekmetric-history'
import { issue, numericId, pageReceipt, record, tekmetricPage, type Page } from './tekmetric-page'
import { importTekmetricPeople } from './tekmetric-people'
import { importTekmetricRegister } from './service'
import { reject } from './types'

export async function moveTekmetricPage(db: D1Database, actor: Actor, authority: Authority,
  input: Parameters<typeof tekmetricPage>[0] & { roles?: unknown; fingerprint?: unknown }, apply: boolean) {
  if (actor.role !== 'owner') reject('FORBIDDEN', 'Only the owner can move in a Tekmetric API capture.', 403)
  const page = tekmetricPage(input)
  const approval = apply ? { fingerprint: input.fingerprint } : undefined
  switch (page.kind) {
    case 'customers':
    case 'vehicles':
      return importTekmetricRegister(db, actor, authority, page, approval)
    case 'employees':
      return importTekmetricPeople(db, actor, authority, page, input.roles ?? {}, approval)
    case 'repair-orders':
      return moveHistory(db, actor, authority, page, approval)
    default: {
      await authorize(db, actor, authority)
      const receipt = pageReceipt(page, 0, page.rows.map(row => issue(row,
        row.payload.deletedDate != null ? 'deleted_in_source' :
        page.kind === 'appointments' ? 'appointment_requires_reviewed_service_and_resource_mapping' :
        'job_requires_exact_revision_and_work_evidence')))
      const details = page.kind === 'jobs' ? ['parts','labor','fees','discounts'].map(entity => {
        const notCarried = page.sourceRows.flatMap(job => {
          const children = job[entity]
          return Array.isArray(children) ? children.map(child => ({
            parentId: numericId(job.id) ? job.id : null,
            id: record(child) && numericId(child.id) ? child.id : null,
            reason: 'parent_job_requires_exact_revision_and_work_evidence',
          })) : []
        })
        return {entity, counts: {in: notCarried.length, carried: 0, notCarried: notCarried.length}, notCarried}
      }).filter(detail => detail.counts.in > 0) : []
      const fingerprint = sha256(canonicalJson({ ...receipt, details }))
      if (approval && approval.fingerprint !== fingerprint)
        reject('TEKMETRIC_REVIEW_CHANGED', 'The file changed. Preview it again.')
      return { ...receipt, fingerprint, details }
    }
  }
}

async function moveHistory(db: D1Database, actor: Actor, authority: Authority, page: Page, approval?: {fingerprint: unknown}) {
  const preview = await previewTekmetric(db, actor, authority, page.raw, page)
  const receipt = pageReceipt(page, preview.rows.length, preview.rejected, preview.notes)
  const result = { ...receipt, fingerprint: preview.fingerprint, totals: preview.totals, unmatched: preview.unmatched,
    carriedIds: preview.rows.map(({order}) => order.sourceId) }
  if (!approval) return result
  const applied = await applyTekmetric(db, actor, authority, page.raw, approval.fingerprint, page)
  return { ...result, added: applied.added, updated: applied.updated }
}
