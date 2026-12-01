# Current report exports

## Weekly shop report

Open **Repair orders → Weekly shop report** as the owner, or use
`GET /api/mallet/reports/weekly?week=2026-10-26` for the JSON dataset. `week`
selects the Monday of a completed shop-local week. With no date, the report
opens the most recently completed week. The sales and car-count rules follow
the [sales report](sales-report.md). Choose **Download weekly CSV** or add
`format=csv` to the request to download the selected week. The pickup rate counts completed repairs
included in car count that had a promise in force at completion. A repair
completed at or before its promise counts as on time. Technician sold hours
use the time of customer authorization. Billable and total clocked job time
use the latest approved intervals, clipped at the two local week boundaries.
Each component links to the contributing repair orders.

Enable weekly email on that page after fresh confirmation. The first eligible
send follows the close of the week in which the owner consented. A delayed
tick keeps the original week boundaries and each week can be claimed once.
The email includes the summary and a link to the signed-in report. The CSV
includes absolute repair-order links. RER managed mail links to the owner-only
CSV download. Resend, SendGrid and Cloudflare Email Sending attach the CSV.
The page shows the last attempt and outcome and lets the owner turn off email.
Saving the shop time zone again requires fresh weekly consent. The report uses
retained workshop data as of the read or email attempt, so later credits and
approved edits can change past totals.

## Fixed-date datasets

Use an active native session to request either current dataset:

- `GET /api/mallet/reports/technicians?from=2026-10-01&to=2026-10-31`
- `GET /api/mallet/reports/turnaround?from=2026-10-01&to=2026-10-31`

The default is JSON; `format=json` is equivalent. Add `format=csv` for a CSV
attachment or `format=xlsx` for an Office Open XML workbook. All formats use the same report projection and permissions on
every request. No export token or additional permission is created. Technician
reports give owners all rows and payroll cost, admins all rows without payroll
cost, and members only their own row without payroll cost. Turnaround reports
use existing workshop assignment/helper visibility. Agents are refused; a
revoked native session cannot download either dataset.

`from` and `to` are inclusive UTC calendar dates, each defaulting to today. The
maximum period is 366 days. Invalid dates, unsupported filters or formats, and
repeated query parameters are refused. These endpoints currently support only
`from`, `to` and `format`; they do not support a location filter. Sales exports
use a separate, installation-local date convention: see [sales-report.md](sales-report.md).

JSON technician datasets contain `period`, `generatedAt` and `technicians`.
Each technician supplies hours, ratios, counted timer intervals with retained
revisions/corrections, authorized sold labor and assignment history. Owners
also receive pay cost, unrated time and rate history. JSON turnaround datasets
contain `period`, `generatedAt`, `coverage` and `repairs`, with cycle/elapsed
time, observed stage intervals/totals, source event IDs and promise comparison.
See [turnaround.md](turnaround.md) for definitions and coverage boundaries.

CSV uses UTF-8, a header row, CRLF records and quoted fields with doubled quotes.
The fixed columns in order are `Record`, `TechnicianId`, `JobId`, `SourceId`,
`Metric`, `Value`, `Unit`, `At`, `Stage`, `From`, `To`, `Description`, `JobURL`.
Metadata records give the schema (`mallet-technician-csv/v1` or
`mallet-turnaround-csv/v1`), requested dates, UTC zone and generation time.
Definition records state coverage. These v1 layouts describe the current
exports; incompatible layouts require a new schema value.

Technician CSV records are summaries, counted timers, sold labor lines and
assignment changes. The sold-labor `SourceId` is the estimate ID and `Metric`
is its line ID; timer `SourceId` identifies the retained timer. Full revision
and correction objects remain available in JSON. Turnaround CSV records are
repair coverage, cycle/elapsed summaries, individual stages, stage totals and
promise comparisons. Stage `SourceId` identifies the retained stage observation;
promise `SourceId` identifies its retained promise. `JobURL` opens the source
repair under the reader's existing permissions. `From` and `To` on stage rows
are exact UTC timestamps, while the period metadata uses calendar dates.

Durations are integer milliseconds, sold labor is thousandths of an hour,
ratios are tenths of a percent and pay cost is integer USD cents. Blank values
mean unavailable or no denominator, not zero. Negative completion variance
remains numeric and means early completion. Text with a spreadsheet formula
prefix is prefixed with an apostrophe; embedded commas, quotes and newlines
remain inside the quoted field. CSV is a readable report export, not an import
format or a replacement for the complete product archive.

Downloads are read-only, private and not cached. Each is computed from current
native records, so live running timers can change between requests; it is not
an issued, retained financial snapshot. Restoring product history reproduces
closed-job and stopped-timer values under fresh native authority. The export includes no credentials. Personally saved filters and durable scheduled delivery receipts are product records; local standing delivery authority is excluded from archives.

Personally saved filters retain fixed inclusive UTC dates and never grant report access. JSON, CSV and XLSX downloads use the same current permissions; XLSX contains data cells without formulas. Current-owner schedules require fresh confirmation and explicit recorded recurring consent, send CSV only to that owner’s unchanged native email, and recheck active owner role, account version and address per occurrence. One durable claim prevents replay; failed or uncertain handoff disables future delivery. Local schedule authority is excluded from archives; restored consent and delivery receipts are evidence only. Delivery receipts retain a SHA-256 hash rather than another copy of private report contents. Base mail acceptance is labelled handed to the provider, never delivered.

Native personally saved filters, JSON, formula-safe CSV and XLSX exports and explicit owner-to-self scheduled CSV Base mail handoffs now ship. Conservative personal-filter and scheduled-mail scope awaits ct mallet-report-delivery-i797: personal filters confer no authority; fresh-confirmed current-owner consent only, unchanged native owner email, current role and account-version recheck per occurrence, one claim without retry, failed or uncertain outcome disables delivery, and no restored schedule authority. Location-manager scheduling remains GOV-001 and SHOP-001; reconciled imported-history provenance and completeness remain MOVE-009 through MOVE-013 and require authorized source evidence. No delivery or migrated-history completeness claim is made. REPORT-006 remains PARTIAL.
