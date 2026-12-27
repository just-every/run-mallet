import type {Row} from '../model'
import {e, money, when} from './common'
import {lineTax} from './tax'
import {lineLink, quantityText, sourceKey, unitPrice, type EstimateLine, type RepairLines} from './repair-lines'

export const printPath = (estimate: Row, revision: number) =>
  `/app/estimates/${encodeURIComponent(estimate.id)}/print?revision=${revision}`

// Manual revisions can mint new IDs for all lines. Compare identical quoted
// terms one for one. Only a retained line ID establishes an edit to a line.
function terms(line: EstimateLine) {
  return JSON.stringify([
    line.kind, line.description, line.quantityMilli, line.unitCents, line.unitDiscountCents ?? 0,
    line.taxable, line.taxRateMillionths, line.salesTaxCents, line.totalCents,
    line.replaces && sourceKey(line.replaces),
  ])
}

function compare(previous: EstimateLine[], next: EstimateLine[], view: RepairLines) {
  const rows: string[] = []
  const summary = (line: EstimateLine) => {
    const source = line.replaces && view.find(line.replaces)
    const price = line.unitDiscountCents ? `(${money(line.unitCents)} less ${money(line.unitDiscountCents)} per unit)` : unitPrice(line)
    return `${e(line.description)} · ${e(line.kind)} · ${quantityText(line, line.quantityMilli)} × ${price} before tax · ${lineTax(line)} · ${money(line.totalCents)} with tax${source ? ' · replacement for ' + lineLink(source) : ''}`
  }
  const earlierIds = new Set(previous.map(l => l.id))
  const byId = new Map(next.map(l => [l.id,l]))
  const byTerms = new Map<string, EstimateLine[]>()
  for (const line of next) {
    if (earlierIds.has(line.id)) continue
    const key = terms(line)
    if (!byTerms.has(key)) byTerms.set(key, [])
    byTerms.get(key)!.push(line)
  }
  const unmatched = new Set(next)
  const add = (label: string, body: string) => rows.push(`<li class="plain"><strong>${label}</strong>${body}</li>`)
  for (const line of previous) {
    const match = byId.get(line.id) ?? byTerms.get(terms(line))?.shift()
    if (!match) {
      add('Removed', summary(line))
      continue
    }
    unmatched.delete(match)
    if (terms(line) === terms(match)) add('Unchanged', summary(line))
    else add('Changed', `<span>Before · ${summary(line)}</span><span>After · ${summary(match)}</span>`)
  }
  for (const line of unmatched) add('Added', summary(line))
  return `<ul class="list">${rows.join('')}</ul>`
}

export function earlierRevisions(estimate: Row, view: RepairLines) {
  const {revisions} = estimate
  return revisions.slice(0, -1).map((rev: Row, index: number) => {
    const next = revisions[index + 1]
    const difference = next.totals.totalCents - rev.totals.totalCents
    const delta = difference === 0 ? 'same total' : `${money(Math.abs(difference))} ${difference > 0 ? 'more' : 'less'} with tax`
    return `<details>
      <summary>Compare revision ${e(rev.n)} (superseded) with ${e(next.n)} · ${delta}</summary>
      <div id="estimate-${e(estimate.id)}-r${e(rev.n)}">
      <p>Revision ${e(rev.n)} · ${money(rev.totals.totalCents)} with tax · prepared by ${e(rev.preparedBy?.name)} ${when(rev.preparedAt)}
      ${rev.approval ? ` · approved by ${e(rev.approval.by.name)} ${when(rev.approval.at)}` : ' · no shop approval recorded'}</p>
      ${rev.notes ? `<p>Revision ${e(rev.n)} notes · ${e(rev.notes)}</p>` : ''}
      <p>Revision ${e(next.n)} · ${money(next.totals.totalCents)} with tax · ${next.notes ? e(next.notes) : 'no revision note recorded'}</p>
      ${compare(rev.lines, next.lines, view)}
      <p><a href="${e(printPath(estimate, rev.n))}">View superseded revision ${e(rev.n)}</a> for reference only.</p>
      </div>
    </details>`
  }).reverse().join('')
}
