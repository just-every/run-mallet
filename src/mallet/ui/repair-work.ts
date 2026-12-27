import {human, type Actor} from '../auth'
import type {Row, State} from '../model'
import {qualityStatus} from '../quality'
import {e, field, form, join, money, role, when} from './common'
import {reservedWorkFields} from './inventory'
import {estimateAnchor, estimateLabel, lineLink, openRepair, quantityText, sourceKey, unitPrice, type RepairLines, type EstimateLine} from './repair-lines'
import {invoiceTotals, lineTax} from './tax'

export function partsAndLabor(state: State, job: Row, actor: Actor, view: RepairLines) {
  const manager = human(actor)
  const actuals = job.actuals ?? []
  let work = actuals.length ? `<ul class="list">${actuals.map((entry: any) => {
    const source = view.find(entry)
    const kind = entry.kind === 'labor' ? 'Labor hours' : entry.kind
    return `<li class="plain">
      <span class="row-name">${e(source?.line.description ?? entry.kind)} · ${source ? lineLink(source) : 'Source line unavailable'}</span>
      <span class="row-meta">${join(kind, entry.quantity, entry.by?.name ?? entry.recordedBy?.name)} · revision ${e(entry.revision)} · ${when(entry.at)}</span>
      ${entry.note ? `<span>${e(entry.note)}</span>` : ''}</li>`
  }).join('')}</ul>` : '<p>No parts or labor recorded yet.</p>'
  if (!openRepair(job) || actor.role === 'agent') return work

  for (const q of view.quotes) {
    if (q.status !== 'authorised') continue
    const items = view.items(q).filter(item => item.remaining > 0)
    const available = items.filter(item => !item.hold)
    const revision = q.revisions.at(-1).n
    if (!items.length) continue
    work += `<h3>${e(estimateLabel(q,revision))}</h3>`
    for (const item of items.filter(item => item.hold)) {
      const wait = item.hold === 'PART_NOT_RECEIVED' ? 'physical receipt of the part' : 'return of the outsourced work'
      work += `<p>${e(item.line.description)} · ${quantityText(item.line,item.remaining)} held until ${wait}. ${lineLink(item)}</p>`
    }
    if (!available.length) continue
    const options = available.map(({line,number,remaining}) =>
      `<option value="${e(line.id)}">${number}. ${quantityText(line,remaining)} left · ${e(line.description)} · ${unitPrice(line)}</option>`
    ).join('')
    const max = Math.max(...available.map(item => item.remaining)) / 1000
    work += form('work.record',
      `<label>Authorized item<select name="lineId">${options}</select></label>` +
      field('Quantity used / hours worked','quantity','number',Math.min(1,available[0].remaining / 1000),`required min="0.001" max="${max}" step="0.001"`) +
      field('Work note','note') + (manager ? reservedWorkFields(state,job.id) : ''),
      'Record parts or labor',{jobId:job.id,version:job.version,estimateId:q.id,revision})
  }
  if (manager && actuals.length) {
    const held = state.records.specialPart?.some(p => p.jobId === job.id && p.alternative && !p.receipt)
    if (held) return work + '<p>Completion waits for the <a href="#special-parts">backordered part</a>. An ETA alone does not confirm receipt.</p>'
    const quality = qualityStatus(state,job)
    const checks = quality.ready ? '' : '<p>Completion needs current checks and both signatures in <a href="#quality">Quality &amp; road test</a>.</p>'
    work += form('job.complete', checks + '<p>Review the recorded quantities before completing the repair. Completion ends work entry and further customer decisions on this visit.</p>', 'Complete repair', {jobId:job.id,version:job.version})
  }
  return work
}

type InvoiceLine = EstimateLine & {sourceEstimateId?: string; sourceRevision?: number}

// Reconcile the first quote with the bill. A transferred unit appears in the
// supplement's billed amount and is removed from the original billed amount.
function invoiceComparison(invoice: Row, view: RepairLines, billed: Map<string, number>) {
  const root = view.quotes.find(q => q.id === invoice.estimateId)
  const current = root?.revisions.find((r: Row) => r.n === invoice.estimateRevision)
  const decision = invoice.customerAuthorisation
  if (!root || !current || !decision?.totals || decision.revision !== current.n) return ''
  const first = root.revisions[0]
  const quoted = current.totals.totalCents
  const accepted = decision.totals.totalCents
  const actual = billed.get(root.id) ?? 0
  const total = invoice.totals.totalCents
  if ([...billed.values()].reduce((a,b) => a + b,0) !== total) return ''
  if (first.n === current.n && quoted === accepted && accepted === actual && actual === total && billed.size === 1) return ''
  const difference = total - first.totals.totalCents
  const label = difference ? `${money(Math.abs(difference))} ${difference > 0 ? 'above' : 'below'}` : 'Equal to'
  const rows = [`<li><a href="#${e(estimateAnchor(root,first.n))}">Original estimate · revision ${e(first.n)}</a> · ${money(first.totals.totalCents)}</li>`]
  if (first.n !== current.n) rows.push(`<li><a href="#estimate-${e(root.id)}">Revised to ${money(quoted)} · revision ${e(current.n)}</a></li>`)
  if (quoted > accepted) rows.push(`<li>Less ${money(quoted - accepted)} declined · ${money(accepted)} authorized</li>`)
  if (accepted > actual) {
    const changes = view.items(root).filter(item => item.authorized && item.revision === current.n).map(item => {
      const quantities = item.replacements.map(target =>
        `${quantityText(item.line, target.line.quantityMilli)} moved to ${e(estimateLabel(target.estimate,target.revision))}`
      )
      if (item.remaining > 0) quantities.push(`${quantityText(item.line, item.remaining)} unused`)
      return quantities.length ? `<br>Line ${item.number} · ${quantities.join(' · ')}` : ''
    })
    rows.push(`<li>Less ${money(accepted - actual)} for reduced quantities · ${money(actual)} billed from the original${changes.join('')}</li>`)
  }
  for (const [id, amount] of billed) {
    if (id === root.id) continue
    const q = view.quotes.find(q => q.id === id)
    const rev = invoice.sources?.find((s: Row) => s.estimateId === id)?.revision
    const source = q && rev ? `<a href="#estimate-${e(id)}">${e(estimateLabel(q,rev))}</a>` : 'Additional work'
    rows.push(`<li>Plus ${money(amount)} billed from ${source}</li>`)
  }
  return `<p><strong>${label} the first estimate, including tax.</strong></p><ul>${rows.join('')}</ul>`
}

// Older single-estimate invoices kept the source on the invoice itself.
// Match only frozen invoice entries, never current catalog prices or clock time.
export function invoiceWork(invoice: Row, view: RepairLines) {
  const groups = new Map<string, number[]>()
  for (const entry of invoice.actuals ?? []) {
    const key = sourceKey(entry)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(entry.quantityMilli)
  }
  const sources = new Map<string, string>()
  const billed = new Map<string, number>()
  const lines = invoice.lines.map((line: InvoiceLine) => {
    const estimateId = line.sourceEstimateId ?? invoice.estimateId
    const revision = line.sourceRevision ?? invoice.estimateRevision
    const ref = {estimateId, revision, lineId: line.id}
    const known = !!estimateId && Number.isSafeInteger(revision) && !!line.id
    if (known) billed.set(estimateId, (billed.get(estimateId) ?? 0) + line.totalCents)
    const item = known ? view.find(ref) : undefined
    const entries = known ? groups.get(sourceKey(ref)) : undefined
    const recorded = entries?.reduce((a,b) => a + b, 0)
    const detail = entries && recorded === line.quantityMilli
      ? entries.length === 1 ? '1 work entry' : `${entries.length} work entries · ${entries.map(n => n / 1000).join(' + ')} = ${quantityText(line,recorded)}`
      : 'Work breakdown unavailable'
    const label = !known ? 'Estimate reference unavailable' : item ? estimateLabel(item.estimate,revision) : `Estimate ${estimateId} · revision ${revision}`
    if (known && !sources.has(estimateId)) {
      const source = invoice.sources?.find((s: Row) => s.estimateId === estimateId && s.revision === revision)
      const decision = source?.customerAuthorisation ?? (estimateId === invoice.estimateId ? invoice.customerAuthorisation : null)
      sources.set(estimateId, `<li class="plain">${e(label)} · EstimateId ${e(estimateId)}
        ${decision && decision.revision === revision ? `<span class="row-meta">Decision · ${e(decision.method)} · ${when(decision.at)}</span>` : ''}</li>`)
    }
    return `<li class="plain"><span class="row-name">${e(line.description ?? 'Saved line')}</span>
      <span class="row-meta">${line.kind === 'labor' ? 'Labor hours' : e(line.kind)} · ${e(line.quantity)} × ${unitPrice(line)} before tax · ${money(line.totalCents)} with tax · ${lineTax(line)}</span>
      <span>${item ? lineLink(item) : e(label)}</span><span class="row-meta">${detail}</span></li>`
  })
  const guide = invoice.sources
    ? 'Use EstimateId and EstimateRevision in the saved CSV. The invoice has its own revision. To distinguish similar items, check the numbered lines on this repair.'
    : 'This invoice records its estimate on the invoice itself. Older CSV files may omit the estimate ID.'
  return `<p class="number">${e(invoice.number)}</p>
    <p class="muted">Invoice revision ${e(invoice.revision)}${invoice.preparedAt ? ' · prepared ' + when(invoice.preparedAt,undefined,'date-year') : ''}</p>
    ${invoiceComparison(invoice,view,billed)}
    <p>${lines.length} invoice ${lines.length === 1 ? 'line' : 'lines'}. ${groups.size ? 'Work entries for the same estimate, revision and line are combined once. Declined and unused quantities are excluded.' : 'This invoice has no saved work entries.'}</p>
    <ul class="list">${lines.join('')}</ul>${invoiceTotals(invoice.totals)}
    <p class="muted">Prepared by ${e(invoice.preparedBy.name)} (${e(role(invoice.preparedBy.role))})${invoice.approval ? ` · Approved by ${e(invoice.approval.by.name)}` : ''}</p>
    ${sources.size ? `<details><summary>Match estimates to invoice rows</summary><p>${guide}</p><ul class="list">${[...sources.values()].join('')}</ul></details>` : ''}`
}
