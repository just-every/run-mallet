import { mitchellFormat } from '../imports/mitchell1'
import type { MoveInInput } from '../imports/types'
import { box, e } from './common'

export function mitchellCard() {
  return box('Mitchell 1 Manager SE', `<p>Bring in vehicles and their customer details from a Manager SE Followup.csv export.</p>
    <form method="post" enctype="multipart/form-data" action="/app/move-in/mitchell1/preview">
      <label>Followup.csv<input type="file" name="followup" accept=".csv,text/csv" required></label>
      <button>Preview Mitchell 1 import</button>
    </form>`)
}

export function mitchellReviewInput(input: MoveInInput) {
  if (input.format !== mitchellFormat) return undefined
  return `<input type="hidden" name="format" value="${mitchellFormat}"><input type="hidden" name="csvBase64" value="${e(input.csvBase64)}">`
}
