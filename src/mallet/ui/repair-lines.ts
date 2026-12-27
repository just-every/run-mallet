import type {Row, State} from '../model'
import type {Line} from '../money'
import {authorizedCap, jobEstimates, replacementOrdered, reservedQuantity} from '../supplement-scope'
import {availability} from '../flow'
import {e, money} from './common'
export {openRepair} from '../flow'

type Source = {estimateId: string; revision: number; lineId: string}
export type EstimateLine = Line & {replaces?: Source & {quantityMilli: number}}
export const sourceKey = ({estimateId, revision, lineId}: Source) => JSON.stringify([estimateId, revision, lineId])
export const estimateName = (q: Row) => q.supplementOf ? `Supplement ${q.sequence}` : 'Original estimate'
export const estimateAnchor = (q: Row, revision: number) =>
  `estimate-${q.id}${revision === q.revisions.at(-1).n ? '' : '-r' + revision}`
export const estimateLabel = (q: Row, revision: number) => `${estimateName(q)} · revision ${revision}`
export const unitPrice = (line: EstimateLine) => money(line.unitCents - (line.unitDiscountCents ?? 0))
export const quantityText = (line: EstimateLine, milli: number) => `${milli / 1000}${line.kind === 'labor' ? ' h' : ''}`

export type WorkLine = {
  estimate: Row
  revision: number
  number: number
  line: EstimateLine
  authorized: boolean
  recorded: number
  remaining: number
  replaceable: number
  hold: 'PART_NOT_RECEIVED' | 'SUBLET_CUSTODY' | null
  replacements: WorkLine[]
}

export const lineAnchor = (item: WorkLine) => `estimate-${item.estimate.id}-r${item.revision}-line-${item.number}`
export const lineLabel = (item: WorkLine) => `${estimateLabel(item.estimate, item.revision)} · line ${item.number}`
export const lineLink = (item: WorkLine) => `<a href="#${e(lineAnchor(item))}">${e(lineLabel(item))}</a>`

// Only the displayed repair's estimates and actuals supply lines. For assigned staff
// check operational holds separately, without including purchasing records in the view.
export function repairLines(state: State, job: Row) {
  const quotes = jobEstimates(state, job)
  const status = availability(state)
  const superseded = new Set(quotes.filter(status.superseded).map(q => q.id))
  const recorded = new Map<string, number>()
  for (const work of job.actuals ?? []) {
    const key = sourceKey(work)
    recorded.set(key, (recorded.get(key) ?? 0) + work.quantityMilli)
  }
  const bySource = new Map<string, WorkLine>()
  const lines = new Map<string, WorkLine[]>()
  for (const estimate of quotes) {
    const {n, lines: items} = estimate.revisions.at(-1)
    const decision = estimate.authorisation
    lines.set(estimate.id, items.map((line: EstimateLine, index: number) => {
      const ref = {estimateId: estimate.id, revision: n, lineId: line.id}
      const key = sourceKey(ref)
      const authorized = decision?.revision === n && decision.lineIds.includes(line.id)
      const used = recorded.get(key) ?? 0
      const cap = authorized ? authorizedCap(state, estimate, line) : 0
      const remaining = cap - used
      const replaceable = remaining > 0 && !replacementOrdered(state, job, estimate, line.id)
        ? Math.max(0, cap - Math.max(used, reservedQuantity(state, ref))) : 0
      const item: WorkLine = {
        estimate, revision: n, number: index + 1, line, authorized, recorded: used, remaining, replaceable,
        hold: remaining > 0 ? status.hold(job.id, estimate.id, n, line.id) : null,
        replacements: [],
      }
      bySource.set(key, item)
      return item
    }))
  }
  const find = (ref: Source) => bySource.get(sourceKey(ref))
  for (const item of bySource.values()) {
    if (item.authorized && item.line.replaces) find(item.line.replaces)?.replacements.push(item)
  }
  return {quotes, superseded, find, items: (q: Row) => lines.get(q.id) ?? []}
}
export type RepairLines = ReturnType<typeof repairLines>
