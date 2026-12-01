Bring your customer and asset register across from RepairShopr without retyping it. You save two lists from RepairShopr, Mallet shows you exactly what it will add, and nothing changes until you approve that exact plan. You can undo it afterwards.

Move-in brings the register: customers and their assets. Past tickets, appointments, estimates, invoices and payments stay in RepairShopr. Mallet makes no call to RepairShopr and never needs your RepairShopr password or API key.

## Save the two lists

Mallet reads the responses of two RepairShopr API endpoints, saved as JSON:

- `GET /customers` returns `{"customers":[...],"meta":{...}}`.
- `GET /customer_assets` returns `{"assets":[...]}`.

Save each response whole, including the outer object, not just the list inside it. Both endpoints are paginated: Mallet reviews only the records you give it, and warns when `meta.total_pages` says there are more pages. One move-in takes up to 100 customer and asset records together, up to 128 KiB of JSON, and up to 16 KiB per record; move a larger register in several batches.

The source contract is RepairShopr's official [OpenAPI document](https://api-docs.repairshopr.com/swagger.json), checked on 16 October 2026, and its [API documentation](https://api-docs.repairshopr.com/).

## 1. Preview the move

In Mallet, open **Move in** and paste the two responses into **Customers response JSON** and **Vehicles response JSON**. Press **Dry run — preview changes**.

The dry run writes nothing. **Review this exact plan** shows how many source records were read, every asset that will be added with its customer, any rejected records, and notes on fields that do not map. It ends with a review fingerprint: a code that stands for exactly this plan.

## 2. Apply the reviewed plan

Tick **I approve this fingerprint and its listed changes.** and press **Apply reviewed import**. Mallet applies only the plan you reviewed; if either list has changed, it needs a fresh preview.

Large moves are applied in batches. The journal shows **Import progress**; if it stops part-way, press **Continue approved import**.

Keep the import job ID the journal shows. **Read the journal or undo** on the **Move in** page opens that journal again by its ID.

## 3. Undo, if you need to

The journal's **Undo this import** removes the assets the move-in added. It refuses to remove an asset that has been changed or booked into a repair since the move-in, so work you have done in Mallet is never lost. The journal and the original files are kept.

## Mapping and review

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
whole affected files, including shared files, and leaves the permitted service
and financial history. Import holds protect those shared files.
