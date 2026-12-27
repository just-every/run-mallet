import type {Row, State} from '../model'
import {box, e, join, money, person, rows, when, type Names} from './common'
import {eventNames} from './repair'
import {revisionAnchor, revisionStatus} from './estimate-history'
import {estimateAnchor, estimateLabel, lineLink, quantityText, type RepairLines} from './repair-lines'

function estimateEvent(event: Row, q: Row, view: RepairLines) {
  const data = event.data ?? {}
  const rev = q.revisions.find((r: Row) => r.n === data.revision)
  if (!rev) return ''
  const anchor = q.revisions.length > 1 ? revisionAnchor(q,rev.n) : estimateAnchor(q,rev.n)
  const label = `${estimateLabel(q, rev.n)} (${revisionStatus(q,rev.n,view)})`
  let detail = `<a href="#${e(anchor)}">${e(label)}</a>`
  if (event.kind === 'estimate.prepare' && q.reason) detail += ` · ${e(q.reason)}`
  if (event.kind === 'estimate.markSent') detail += ` · ${e(data.method)} · recorded handoff`
  if (Array.isArray(data.lineIds)) {
    const accepted = new Set(data.lineIds)
    const declined = rev.lines.filter((line: Row) => !accepted.has(line.id))
    detail += ` · ${e(data.method)} · ${accepted.size} of ${rev.lines.length} authorized`
    if (declined.length) detail += `<br>Declined · ${declined.map((l: Row) => e(l.description)).join(', ')}`
  }
  return detail
}

export function visitHistory(state: State, job: Row, names: Names, view: RepairLines) {
  const events = rows(state,'event').filter(v => v.jobId === job.id).sort((a,b) => a.at.localeCompare(b.at))
  const assignment = (plan: Row) => `${join(person(names,plan.technicianId),plan.bayId)} · ${when(plan.startAt,plan.endAt)}`
  const details = (event: Row) => {
    const data = event.data ?? {}
    if (event.kind.startsWith('estimate.')) {
      const q = view.quotes.find(q => q.id === event.subjectId)
      if (q) return estimateEvent(event,q,view)
    }
    if (event.kind === 'work.record') {
      const item = view.find(data)
      if (item) return `${e(item.line.description)} · ${quantityText(item.line,data.quantityMilli)} · ${lineLink(item)}`
    }
    if (event.kind === 'job.book') return assignment(data)
    if (event.kind === 'job.complete') return e(data.note)
    if (event.kind.startsWith('dispatch.')) {
      const plan = rows(state,'proposal').find(p => p.id === event.subjectId && p.jobId === job.id)
      const why = plan?.reason ? `<br>${e(plan.reason)}` : ''
      if (event.kind === 'dispatch.prepare' && data.plan) return `Proposed · ${assignment(data.plan)}${why}`
      if (event.kind === 'dispatch.approve' && data.before && data.after) {
        return `From ${assignment(data.before)}<br>To ${assignment(data.after)}${why}`
      }
    }
    if (event.kind === 'quality.takeover') return `${e(person(names,data.beforeTechnicianId))} → ${e(person(names,data.afterTechnicianId))} · ${e(data.reason)}`
    if (event.kind.startsWith('handoff.')) {
      const handoff = rows(state,'handoff').find(h => h.id === event.subjectId && h.jobId === job.id)
      const from = data.fromId ?? handoff?.fromId
      const to = handoff?.toName ?? person(names,data.toId)
      const note = event.kind === 'handoff.decline' ? data.reason : handoff?.note
      return `${from ? `${e(person(names,from))} → ${e(to)}` : ''}${note ? ` · ${e(note)}` : ''}`
    }
    if (event.kind === 'specialPart.received') {
      const receipt = data.receipt
      return receipt ? `${receipt.purchaseId ? 'Substitute' : 'Original part'} · ${e(receipt.quantityMilli/1000)} received ${when(receipt.receivedAt)}` : ''
    }
    if (event.kind === 'specialPart.prepareAlternative') {
      const q = view.quotes.find(q => q.id === data.estimateId)
      return q ? `<a href="#estimate-${e(q.id)}">${e(estimateLabel(q,1))}</a>${view.superseded.has(q.id) ? ' (superseded)' : ''}`
        : 'Existing customer price retained. No additional estimate.'
    }
    if (['invoice.prepare','invoice.approve','invoice.export'].includes(event.kind)) {
      const invoice = rows(state,'invoice').find(i => i.id === event.subjectId && i.jobId === job.id)
      return `<a href="#invoice">${join(invoice?.number, 'Invoice revision ' + data.revision)}</a>`
    }
    return data.revision ? `Revision ${e(data.revision)}` : ''
  }
  const asset = rows(state,'asset').find(a => a.id === job.assetId)
  const context = `<p><strong>${e(job.title)}</strong> · ${join(asset?.identifier ?? job.asset?.identifier,job.bayId)} · ${when(job.startAt,undefined,'today')}</p>
    <div class="visit-links"><a href="#job-overview">Back to job</a>${asset ? `<a href="/app/assets/${e(asset.id)}">Every visit for ${e(asset.identifier || asset.label)}</a>` : ''}</div>`
  const timeline = events.length ? `<ul class="list events">${events.map(v => {
    const detail = details(v)
    return `<li class="plain"><span class="row-name">${e(eventNames[v.kind] ?? v.kind)}${v.data?.totals ? ` · ${money(v.data.totals.totalCents)}` : ''}</span>
      ${detail ? `<span>${detail}</span>` : ''}<span class="row-meta">${when(v.at ?? v.createdAt)} · ${e(v.by?.name ?? v.actor?.name)}</span></li>`
  }).join('')}</ul>` : '<p>No events recorded for this visit.</p>'
  return box('Visit history', context + timeline, {id:'visit-history'})
}
