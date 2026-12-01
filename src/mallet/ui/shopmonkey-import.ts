import type { Json } from '../../modules/import-kit/src/d1/index.ts'
import type { ImportPreview } from '../imports/types.ts'
import { fieldCustodyCode } from '../imports/shopmonkey.ts'
import { box, e } from './common'

export function shopmonkeyImportForm() {
  return box('Shopmonkey Paid Invoices', `
    <p>Upload the Excel workbook from Shopmonkey’s Paid Invoices report to add its customer names and vehicles to the register.</p>
    <form method="post" action="/app/move-in/shopmonkey/preview" enctype="multipart/form-data">
      <label>Paid Invoices workbook<input type="file" name="workbook" accept=".xls,.xlsx" required></label>
      <button>Preview Shopmonkey import</button>
    </form>`)
}

export function shopmonkeyImportReview(workbook: string, result: ImportPreview) {
  const vehicles = result.plan.entries.flatMap(entry => entry.effects.map(effect => ({
    vehicle: effect.value as Record<string, Json>, row: entry.source.location.row,
  })))
  const fields = result.diagnostics.filter(item => item.code === fieldCustodyCode)
  const rows = result.diagnostics.filter(item => item.location?.row !== undefined)
  const notes = result.diagnostics.filter(item => !item.location)
  const canApply = vehicles.length > 0 && !result.diagnostics.some(item => item.severity === 'error')
  return box('Review this exact plan', `
    <p>${vehicles.length} vehicles in this review from Shopmonkey Paid Invoices.</p>
    ${notes.map(item => `<p>${e(item.message)}</p>`).join('')}
    <p>Vehicle becomes the register description. The company name or customer name becomes the name on the vehicle record. VIN is the identifier when present, otherwise the license plate is used. Other name or identifier values and all skipped rows stay in the original workbook.</p>
    <ul class="list">${vehicles.map(({ vehicle, row }) => `
      <li class="plain"><span class="row-name">${e(vehicle.label)} · ${e(vehicle.identifier)}</span>
        <span class="row-meta">${e(vehicle.customerName)} · Row ${e(row)}</span></li>`).join('')}</ul>
    ${fields.length ? `<h3>Columns kept in the original workbook</h3><ul>${fields.map(item => `<li>${e(item.message)}</li>`).join('')}</ul>` : ''}
    ${rows.length ? `<h3>Rows to review</h3><ul>${rows.map(item => `<li>${e(item.message)}</li>`).join('')}</ul>` : ''}
    <p>Review fingerprint <code>${e(result.fingerprint)}</code></p>
    ${canApply ? `<form method="post" action="/app/move-in/shopmonkey/apply">
      <input type="hidden" name="shopmonkeyWorkbook" value="${e(workbook)}">
      <input type="hidden" name="fingerprint" value="${e(result.fingerprint)}">
      <label class="check"><input type="checkbox" name="confirm" value="yes" required> I approve this fingerprint and its listed changes.</label>
      <button>Apply reviewed import</button>
    </form>` : '<p><a href="/app/move-in">Return to Move in</a></p>'}`)
}
