import type {Row} from '../model'
import {e, money, when} from './common'
import {lineTax} from './tax'
import {lineLink, quantityText, sourceKey, unitPrice, type EstimateLine, type RepairLines} from './repair-lines'

export const printPath = (estimate: Row, revision: number) =>
  `/app/estimates/${encodeURIComponent(estimate.id)}/print?revision=${revision}`

export const revisionAnchor = (estimate: Row, n: number) => `estimate-${estimate.id}-r${n}`
export const revisionStatus = (estimate: Row, n: number, view: RepairLines) =>
  n === estimate.revisions.at(-1).n && !view.superseded.has(estimate.id) ? 'current' : 'superseded'

// Manual revisions can mint new IDs for all lines. Compare identical quoted
// terms one for one. Only a retained line ID establishes an edit to a line.
function terms(line: EstimateLine) {
  return JSON.stringify([
    line.kind, line.description, line.quantityMilli, line.unitCents, line.unitDiscountCents ?? 0,
    line.taxable, line.taxRateMillionths, line.salesTaxCents, line.totalCents,
    line.replaces && sourceKey(line.replaces),
  ])
}

function compare(previous: EstimateLine[], next: EstimateLine[], before: number, after: number, view: RepairLines) {
  const rows: string[] = []
  const summary = (line: EstimateLine) => {
    const source = line.replaces && view.find(line.replaces)
    const price = line.unitDiscountCents ? `(${money(line.unitCents)} less ${money(line.unitDiscountCents)} per unit)` : unitPrice(line)
    return `<span>${e(line.description)} · ${e(line.kind)} · <strong>Qty ${quantityText(line, line.quantityMilli)}</strong> × ${price} before tax · ${lineTax(line)} · ${money(line.totalCents)} with tax${source ? ' · replacement for ' + lineLink(source) : ''}</span>`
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
  const unmatched = new Map(next.map((line, index) => [line, index + 1]))
  const position = (revision: number, lineNumber: number) => `Revision ${e(revision)}, line ${lineNumber}`
  const add = (label: string, body: string) => rows.push(`<li class="plain"><strong>${label}</strong>${body}</li>`)
  for (const [index, line] of previous.entries()) {
    const from = position(before, index + 1)
    const match = byId.get(line.id) ?? byTerms.get(terms(line))?.shift()
    if (!match) {
      add(`Removed · ${from}`, summary(line))
      continue
    }
    const to = position(after, unmatched.get(match)!)
    unmatched.delete(match)
    if (terms(line) === terms(match)) add(`Unchanged · ${from} → ${to}`, summary(line))
    else add('Changed', `<span>${from}<br>Before · ${summary(line)}</span><span>${to}<br>After · ${summary(match)}</span>`)
  }
  for (const [line, lineNumber] of unmatched) add(`Added · ${position(after, lineNumber)}`, summary(line))
  return `<ul class="list">${rows.join('')}</ul>`
}

export function earlierRevisions(estimate: Row, view: RepairLines) {
  const {revisions} = estimate
  const latest = revisions.at(-1).n
  return revisions.slice(0, -1).map((rev: Row, index: number) => {
    const next = revisions[index + 1]
    const difference = next.totals.totalCents - rev.totals.totalCents
    const delta = difference === 0 ? 'same total' : `${money(Math.abs(difference))} ${difference > 0 ? 'more' : 'less'} with tax`
    return `<details class="revision-comparison">
      <summary>Compare revision ${e(rev.n)} (superseded) with ${e(next.n)} · ${delta}</summary>
      <div id="${e(revisionAnchor(estimate,rev.n))}" tabindex="-1">
      <p>Revision ${e(rev.n)} (superseded) · ${money(rev.totals.totalCents)} with tax · prepared by ${e(rev.preparedBy?.name)} ${when(rev.preparedAt)}
      ${rev.approval ? ` · approved by ${e(rev.approval.by.name)} ${when(rev.approval.at)}` : ' · no shop approval recorded'}</p>
      <p><a href="${e(printPath(estimate, rev.n))}" target="_blank">View superseded revision ${e(rev.n)}</a> for reference only. Opens in a new tab.</p>
      ${rev.notes ? `<p>Revision ${e(rev.n)} notes · ${e(rev.notes)}</p>` : ''}
      <p>Revision ${e(next.n)} (${revisionStatus(estimate,next.n,view)}) · ${money(next.totals.totalCents)} with tax · ${next.notes ? e(next.notes) : 'no revision note recorded'}</p>
      <div class="visit-links"><a href="#${e(revisionAnchor(estimate,latest))}">Revision ${e(latest)} (${revisionStatus(estimate,latest,view)})</a><a href="#visit-history">Visit history</a></div>
      ${compare(rev.lines, next.lines, rev.n, next.n, view)}
      </div>
    </details>`
  }).reverse().join('')
}
