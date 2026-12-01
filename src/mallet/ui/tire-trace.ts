import {fail, type Row, type State} from '../model'
import {installedTires, tirePositions, tireRecall, tireRepair, tireTin} from '../stock-trace'
import {badge, box, e, field, form, join} from './common'

export function tireFormInput(input: Record<string, unknown>) {
 if (input.command !== 'stock.recordTires') return
 input.wheels = tirePositions.flatMap((position, index) => {
  const tin = String(input['tin' + index] ?? '').trim()
  const lot = String(input['lot' + index] ?? '').trim()
  if (input['installed' + index] === 'on') return [{position, tin, lot}]
  if (tin || lot) fail('INPUT', 'Mark the ' + position.toLowerCase() + ' wheel as installed or clear its fields.', null, 400)
  return []
 })
}

export function installedTiresPanel(state: State, job: Row) {
 const set = installedTires(state, job.id)
 const recallLink = '<p><a href="/app/inventory/tires">Search tire recalls</a></p>'
 const anchor = {id: 'installed-tires'}
 if (!tireRepair(job)) {
  if (!set) return ''
  return box('Installed tires',
   `<p>Sale date <time datetime="${e(set.saleDate)}">${e(set.saleDate)}</time></p>
    <ul>${set.wheels.map(wheel => `<li>${join(wheel.position, tireTin(wheel.tin) ?? (wheel.tin ? 'Malformed TIN: ' + wheel.tin : 'TIN missing'), wheel.lot && 'Lot ' + wheel.lot)}</li>`).join('')}</ul>`
   + recallLink, anchor)
 }
 const wheels = tirePositions.map((position, index) => {
  const wheel = set?.wheels.find(wheel => wheel.position === position)
  const tin = wheel ? tireTin(wheel.tin) : null
  const status = !wheel ? '' : tin ? badge('TIN recorded', 'green')
   : badge(wheel.tin ? 'Unresolved · Malformed TIN' : 'Unresolved · TIN missing', 'amber')
  return `<fieldset><legend>${e(position)} ${status}</legend>
    <label class="check"><input type="checkbox" name="installed${index}"${wheel ? ' checked' : ''}> Installed</label>
    ${field('DOT tire identification number (TIN)', 'tin' + index, 'text', wheel?.tin, 'maxlength="100" autocomplete="off" data-tire-scan')}
    ${field('Supplier lot (optional)', 'lot' + index, 'text', wheel?.lot, 'maxlength="200" autocomplete="off" data-tire-scan')}
   </fieldset>`
 }).join('')
 const intro = '<p>Check each installed wheel. Scan or type the full DOT TIN, including its four-digit date code. Leave the TIN blank when it is missing.</p>'
 const saleDate = field('Tire sale date', 'saleDate', 'date', set?.saleDate, 'required')
 return box('Installed tires', intro + form('stock.recordTires', saleDate + wheels, 'Save installed tires',
  {jobId: job.id, version: set?.version ?? 0}, 'tire-capture')
  + recallLink, anchor)
}

// Keyboard-wedge scanners commonly send Enter after a scan. Advance the field
// without submitting a partly entered set.
export const TIRE_SCAN_SCRIPT = `(() => {
 const form = document.querySelector('.tire-capture');
 if (!form) return;
 const fields = Array.from(form.querySelectorAll('[data-tire-scan], button'));
 form.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !event.target.matches('[data-tire-scan]')) return;
  event.preventDefault();
  fields[fields.indexOf(event.target) + 1].focus();
 });
})()`

export function tireRecallPage(state: State, query: string) {
 const matches = tireRecall(state, query)
 const search = `<form method="get">${field('DOT TIN or supplier lot', 'q', 'search', query, 'maxlength="200" required')}<button>Search recalls</button></form>`
 const results = matches.map(match => `<article>
  <h3><a href="/app/jobs/${e(match.jobId)}#installed-tires">${e(match.title)}</a> · ${e(match.identifier)}</h3>
  <p>${join(match.vehicle, match.customer)}<br>Sale date <time datetime="${e(match.saleDate)}">${e(match.saleDate)}</time></p>
  <ul>${match.wheels.map(wheel => `<li>${join(wheel.position, tireTin(wheel.tin) ?? 'TIN unresolved', wheel.lot && 'Lot ' + wheel.lot)}</li>`).join('')}</ul>
 </article>`).join('')
 return '<p><a href="/app/inventory">Stock & receiving</a></p>'
  + box('Find affected repairs', '<p>Enter the full DOT TIN or the exact supplier lot.</p>' + search)
  + (query.trim() ? box('Affected repairs and customers', results || '<p>No installed tires match this search.</p>') : '')
}
