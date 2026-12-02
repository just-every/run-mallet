## Tekmetric Customers CSV

In Tekmetric, open **Customers** and choose **Download CSV**. In Mallet, open **Move in**, select the unedited file under **Tekmetric customer list**, and click **Preview Tekmetric import**. Review the accounts, contacts and any reported rows, then approve the displayed fingerprint and apply. If the journal shows more work, click **Continue approved import**. Find the imported records under **Customers → Customer accounts**. [Tekmetric's export instructions and customer-list template](https://support.tekmetric.com/hc/en-us/articles/360041832613-Export-Submit-Customer-List)

The import maps each customer to an account and a contact. It uses names, company, phone, email and notes. The preview identifies columns and alternate values that stay in the private journal and exact CSV original, such as addresses and source dates. Vehicles, repair orders and other history require separate Tekmetric extracts. Communication consent and customer approval authority stay with the source.

Each review accepts up to 500 customer rows and 128 KiB of UTF-8 CSV. For a larger register, split the CSV by complete records and repeat the header in each file. Keep quoted multiline notes together and preserve values such as ZIP codes with leading zeros. Reapplying the same file resumes or returns the same job. Mallet collapses identical rows and checks a source customer ID when present. Without an ID, Mallet uses the row contents as the identity. The preview reports reused rows and blocks overlap with a customer or contact edited in Mallet. Review new or changed rows against existing accounts before submitting them in a different file. The journal can undo an import while its records are untouched and unused.

## RepairShopr customer and asset snapshots

The RepairShopr move-in brings customers and their assets. Past tickets, appointments, estimates, invoices and payments stay in RepairShopr. Mallet reads saved responses and never needs your RepairShopr password or API key.

### Save the two lists

Mallet reads the responses of two RepairShopr API endpoints, saved as JSON:

- `GET /customers` returns `{"customers":[...],"meta":{...}}`.
- `GET /customer_assets` returns `{"assets":[...]}`.

Save each response whole, including the outer object, not just the list inside it. Both endpoints are paginated: Mallet reviews only the records you give it, and warns when `meta.total_pages` says there are more pages. One move-in takes up to 100 customer and asset records together, up to 128 KiB of JSON, and up to 16 KiB per record; move a larger register in several batches.

The source contract is RepairShopr's official [OpenAPI document](https://api-docs.repairshopr.com/swagger.json), checked on 16 October 2026, and its [API documentation](https://api-docs.repairshopr.com/).

### 1. Preview the move

In Mallet, open **Move in** and paste the two responses into **Customers response JSON** and **Vehicles response JSON**. Press **Dry run — preview changes**.

The dry run writes nothing. **Review this exact plan** shows how many source records were read, every asset that will be added with its customer, any rejected records, and notes on fields that do not map. It ends with a review fingerprint: a code that stands for exactly this plan.

### 2. Apply the reviewed plan

Tick **I approve this fingerprint and its listed changes.** and press **Apply reviewed import**. Mallet applies only the plan you reviewed; if either list has changed, it needs a fresh preview.

Large moves are applied in batches. The journal shows **Import progress**; if it stops part-way, press **Continue approved import**.

Keep the import job ID the journal shows. **Read the journal or undo** on the **Move in** page opens that journal again by its ID.

### 3. Undo, if you need to

The journal's **Undo this import** removes the assets the move-in added. It refuses to remove an asset that has been changed or booked into a repair since the move-in, so work you have done in Mallet is never lost. The journal and the original files are kept.

### Mapping and review

Every source ID and asset `customer_id` must be a positive safe integer. Asset
`customer_id` resolves against the separate customer snapshot; a missing customer
is an error. An embedded asset customer must agree with that ID. Duplicate source
IDs are rejected. Customers remain retained source records; there is no separate
native customer entity in this release. Preview and the journal expose both
source identities for each asset-to-customer link.
Duplicate asset identifiers within the snapshots or against another register
asset are rejected, using the native register's case-insensitive comparison.

| Native field | RepairShopr source |
| --- | --- |
| `id` | Deterministic `rs-` ID derived from the fixed source namespace and asset ID |
| `customerName` | Customer `business_name`, then `fullname`, then joined `firstname`/`lastname` |
| `customerEmail` | Customer `email`, or empty when absent |
| `label` | Asset `name`, required |
| `identifier` | Asset `asset_serial`, required, at most 100 characters |
| `createdAt` | Asset `created_at`, normalized to UTC; missing/null/empty uses `1970-01-01T00:00:00.000Z` |
| `version`, `visits` | `1`, `[]` |

Every original source payload is retained, including unmapped fields such as
properties, notes, contacts, embedded customer data and provider metadata.
Unmapped record fields and wrapper metadata are reported in diagnostics. No
unknown field is promoted into an active permission, message or financial record.
Base's credential policy rejects credential-bearing input, including portal URLs
with access keys; it never silently deletes credentials from an apparently exact
original.

Inputs are JSON **objects**. The exact originals retained by this interface are
the UTF-8 bytes of `JSON.stringify` of each accepted snapshot object, with its
property order and all JSON fields preserved. Original file whitespace and
numeric spelling cannot be recovered from a parsed JSON object. The two retained
artifacts are named `repairshopr-customers.json` and `repairshopr-assets.json` and
include their byte counts and SHA-256 digests. The journal returns Base's verified
base64 originals for download. Fixtures under `tests/fixtures/repairshopr` contain
only synthetic data and are never loaded as application seed data.

## Move in from Shopmonkey

1. In Shopmonkey, open **Reports → Paid Invoices**. For a multi-shop account, select the location that corresponds to this Mallet workshop. Set **Invoiced Date** to **All Time** or a smaller date range. Clear the separate **Fully Paid Date** filter if you want all fully paid invoices in the invoiced date range. Include **Order #**, the customer name columns, **Vehicle**, **VIN**, **License Plate**, **Invoiced Date**, and **Fully Paid Date**. Click **Export XLS**. [Shopmonkey’s Paid Invoices guide](https://support.shopmonkey.io/hc/en-us/articles/44630204756500-Paid-Invoices-Report)
2. In Mallet, open **Move in → Shopmonkey Paid Invoices** and upload the workbook. Review the vehicle mappings, skipped rows, workbook-only columns and fingerprint, then approve and apply. If the journal shows more work, select **Continue approved import**. The journal lets you download the exact workbook while it is retained and undo registrations that remain eligible for removal.
3. Each import accepts a single-sheet XLS or XLSX workbook up to 128 KiB and 100 invoice rows. Export smaller, nonoverlapping date ranges when needed. Repeat rows for the same VIN or plate are consolidated. Conflicting rows in one workbook are listed for review. A conflict with an earlier import or an existing vehicle must be resolved before the new file can be approved.

The register receives the vehicle description, the company or customer name, and one identifier. VIN takes precedence over plate. If a later report uses a different identifier for the same vehicle, match it to the existing registration before applying. Other source names and identifiers, order numbers, dates, invoice amounts, payment details, and any other workbook columns remain in the original file. This report covers vehicles on fully paid invoices in the selected period. For full customer accounts, repair history and financial records, keep the source system or separate exports available.
## Mitchell 1 Manager SE

In Manager SE, open **Reports → Follow Up → `*MM – Create Data Export File`**.
Set **Report to** to **Screen**, choose **Select by Vehicle**, and check the
service dates and filters that determine which vehicles are included. Select
**Search**, then **Print** and **Save** to get `Followup.csv`. [Mitchell 1 export instructions](https://kb.mitchell1.com/articles/id-321/)

In Mallet, open **Move in → Mitchell 1 Manager SE**, choose the original CSV,
then select **Preview Mitchell 1 import**. Read the row notes and approve the
review fingerprint. If the journal shows work remaining, select **Continue
approved import**. To abandon a partial import, choose **Stop and roll back
this import** in its journal. The journal also lets you undo a completed import
whose vehicles have seen no later workshop changes.

Each vehicle gets its year, make, model, plate (or fleet unit number when the
plate is blank), and the customer's company or name and optional email.
Rows without enough information are listed as skipped. Identical rows collapse;
conflicting vehicle IDs or plate/unit numbers require a corrected export.
If a later file overlaps with an earlier import, leave out any overlapping
vehicle whose source fields or workshop record have changed. Reapplying the
same file resumes or returns the existing job. The journal retains the exact
CSV, including phone numbers, dates, balances, and skipped rows. Standalone
customer accounts, repair history, and financial records require separate migration.
Eligible personal erasure withdraws the original files for that source customer.
Each review accepts up to 100 data rows and 128 KiB. Export larger registers in
batches using the Manager SE filters.

## Tekmetric repair history

The owner can import posted repair orders from a saved Tekmetric API capture.
In **Move in**, choose the file and select **Preview Tekmetric history**.
Review the order count, original amounts and unmatched vehicles, then choose
the same file again and approve the import. Preview writes nothing. Changing any
file bytes or a proposed vehicle link requires a fresh preview. When an optional
amount is present on only some orders, the preview shows how many supplied it.

Use one authorized `GET /repair-orders` JSON response page from one Tekmetric
shop. Keep the orders in `content`. Use posted or posted-to-A/R orders with
status ID 5 or 6, `postedDate` with a timezone, and positive integer `id`,
`shopId`, `repairOrderNumber` and `vehicleId` fields. Supply the status as
`repairOrderStatus.id` or `repairOrderStatusId`. Each order needs
`totalSales` in integer cents as supplied by the API. Mallet also retains
`taxes`, `amountPaid`, `laborSales`, `partsSales`, `subletSales`, `feeTotal`
and `discountTotal` when supplied, and shows their sums for the file.

To link orders, add a top-level `vehicles` array with each source vehicle's
`id` and `vin` from the saved Tekmetric vehicle response. An optional
`capturedAt` records when the page was saved. Keep credentials out of the
file. One file can contain up to 100 orders and 128 KiB of JSON. Review
larger captures one saved page at a time. [Tekmetric API](https://api.tekmetric.com/)

Mallet links an order when its VIN matches exactly one vehicle identifier in
the register, ignoring letter case. Unmatched orders are searchable and show
their source vehicle ID. Supply missing VINs in the capture and add matching
VINs to the register, then review again to link those orders.

Open **Imported repair history** from **Customers** or from a vehicle's
**Every visit** panel. Search by repair order number, VIN or vehicle name.
History records retain the original source IDs, dates, amounts and file
digest. Overlapping files add each source order once per Tekmetric shop.
If a later capture changes the retained amounts or other order facts,
Mallet refuses those changes and preserves the first record.

The history is read-only and creates no live repair orders, invoices or
payments. The owner can download each exact source file from its apply receipt.
The history links to the first source file for each order when it is available.
The original preserves all the fields supplied, including any report filters,
snapshot metadata, job details and vehicle fields outside the search view.
Files are included in the workshop backup. Eligible customer erasure withdraws
whole affected files, including shared files and captures that list the vehicle
by VIN without one of its orders. Permitted service and financial history stay
available. Import holds protect those shared files.

## Agent move-in from Tekmetric API files

Use this route when your shop already has authorized read-only Tekmetric API
captures. Save each endpoint response as its own unedited UTF-8 JSON file with
the original `content`, `number`, `numberOfElements`, `totalPages` and
`totalElements`. Keep the selected shop ID and source query filters in your
cutover receipt. Check the saved page numbers and the summed row counts against
each capture's `totalElements`. Each customer, vehicle, employee and repair-order row must identify the selected shop. Mallet never connects to Tekmetric. The customer
CSV route above remains available for shops with the customer-list download.
[Developer portal](https://api.tekmetric.com/)
[Customer CSV instructions](https://support.tekmetric.com/hc/en-us/articles/360041832613-Export-Submit-Customer-List)

**Landing blocker for earlier rehearsals.** The pre-review customer mapping
(`tekmetric-api-customers-v1`) stored an account and its contact under one
source record. The import kit cannot erase that record independently. A
personal-erasure preview identifies affected accounts before it writes anything.
Those journals still need a migration. New customer imports use separate
custody records for the account and contact.

1. Use a native owner session at this installation's origin. Send its session
   cookie and the matching `Origin` on each POST. The staff apply requires the
   owner's normal fresh sign-in proof. Preparation keys lack import authority.
2. Call `POST /api/mallet/imports/tekmetric-page-preview` with JSON containing
   `entity`, `shopId` and `raw`. Set `raw` to the file's UTF-8 text. Send
   the employee role mapping as `roles`, an object keyed by Tekmetric
   employee ID containing `owner`, `admin` or `member`. Review the proposed
   counts and `notCarried` and `notes` arrays before approving.
3. Call `POST /api/mallet/imports/tekmetric-page-apply` with the same data
   and the returned `fingerprint`. An apply counts completed records in
   `counts.carried` and lists their IDs in `carriedIds`. Register pages can
   have `counts.pending`. Resubmit the exact approved request until the job
   reaches `completed`. The existing `/api/mallet/imports/resume` and
   `/api/mallet/imports/journal?id=…` can also continue or inspect a known
   register job. Keep receipts and reconcile unique source IDs across pages.
4. Apply `customers` before `vehicles`, then apply `repair-orders`. Use one
   register capture per shop. CSV customer rows carry a separate source
   identity from API customers. Review the crosswalk before using both
   register formats at the same destination.

Mallet displays repair history in USD. Confirm the source shop uses USD when the file omits a currency. A repair order with an explicitly different currency is reported and excluded from the totals.

Each file may contain up to 100 rows and 128 KiB. Source row numbers in
receipts start at 1. Duplicate rows, discarded records and fields kept only
in custody are identified by row and source ID. Exact register and posted
order files that produced native records are available through their journal
or history original-download route. For files with no imported rows, retain
your source alongside the receipt. Keep all originals private.

| Entity | Mallet mapping and receipt |
| --- | --- |
| `customers` | Account and contact with source ID, name, business classification, contact name, email, primary phone and notes. Extra phones, addresses, source dates, A/R settings and marketing flags stay in the original. Contact is initialized with no outbound permission. Review any consent or separate payer/authorizer evidence in its own workflow. |
| `vehicles` | Vehicle and source customer account link. Year, make, model, trim, engine and drivetrain carry into the register. The identifier uses VIN, plate or unit number in that order. The original keeps alternate identifiers and other fields not listed above. Missing customers and conflicting identifiers are reported. |
| `employees` | Source status comes from `deletedDate`. An existing owner must match the captured owner, and the role for each other employee requires the reviewed mapping. Active people start as active and deleted people arrive inactive. Their normal sign-in works without an invitation. The receipt reports employee fields that have no native equivalent. Mail, credential bindings, invitations and sessions are never created by import. |
| `repair-orders` | Posted orders and posted-to-A/R orders appear in repair history with source IDs, posting timestamp, status and original integer cents. A prior API vehicle import lets the order link by Tekmetric ID. A current payer can see the order number and posting time for its own identified vehicle and source customer. Other history stays private to the shop. Open, saved and deleted orders appear as exceptions. Source jobs, amounts and external links stay in custody as supplied. |
| `appointments` | Each row is reported. A live reservation requires reviewed service and resource mapping. |
| `jobs` | Each row and supplied parts, labor, fees and discounts are reported. Binding an imported job requires exact approval revisions and work evidence. |

The owner can inspect native results at **Customer accounts**, **Customers**,
**Imported repair history** and **Operator access**. Imported monetary figures
are historical reference. Keep the source available for live repair orders,
source documents and attachment downloads, invoices, deposits and customer
consent requiring separate migration.
