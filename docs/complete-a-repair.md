A repair in Mallet follows the job across the counter: book the vehicle in, price it, record exactly what the customer said yes to, record the work, and hand over with one invoice. Each step is a button on the job's page, and each one is recorded with who did it and when.

The example below uses a 2017 Toyota Corolla in for an oil service. Prices and invoices are in USD. Before the first estimate, enter your shop's sales tax rate during setup or open **Sales tax** at `/app/tax`. Parts start taxable and labor exempt; choose the treatment that applies to your shop. Mallet does not look up state or county rates.

## 1. Add the customer's vehicle

In **Customers**, fill in **New repair order**:

- **Customer name** and **Customer email**.
- **Vehicle**: what it is, such as `2017 Toyota Corolla`.
- **Plate or VIN**: the license plate or VIN. It must be unique in your register.

Press **Add vehicle**. Mallet opens the vehicle's page.

## 2. Book in a visit

On the vehicle's page, use **Book in a visit**:

- **Repair request**: what the customer asked for, such as `Oil service`.
- **Bay**, and the **Technician**, chosen from the workshop's people.
- **Start (with timezone)** and **End (with timezone)**, written like `2026-10-19T09:00:00-04:00` (9 am Eastern daylight time).

Press **Book visit**. Mallet refuses the booking if it overlaps another open job in the same bay or with the same technician, and shows each overlapping job with a link and a way back to the booking form. [Bookings and service history](/docs/bookings-and-history) has more on times and technicians.

## 3. Prepare the estimate

The job's page opens with **Estimate & customer authorization**. **Prepare estimate** takes one part line and one labor line:

- **Part description**, **Part quantity** and **Part unit price (before tax)**.
- **Labor description**, **Labor hours** and **Labor rate (per hour, before tax)**.
- **Notes**, if you want them.

Prices are entered before sales tax in USD. Mallet applies your configured rate to the taxable categories and shows sales tax separately. Each line's subtotal and tax round to cents before the totals are added. The estimate revision saves its rate and tax treatment, so changing the shop's settings later leaves it and its resulting invoice unchanged. Estimates with more lines (up to 100) come through the command API, usually from an agent; see [People, roles and agent keys](/docs/people-and-agents).

## 4. Approve and share it

Check the lines and press **Approve estimate**. This approves this exact revision and price.

Then **Open printable estimate** to print it or show it to the customer, and record how you shared it with **Shared by** (printed, email, in person or phone) and a **Handoff note**. Press **Record estimate shared**.

**Record estimate shared** logs a manual handoff. It sends no email and confirms no delivery. In **Approvals**, open the repair order beside the shop approval to see the exact revision reviewed.

If the job changes before the customer answers, use **Prepare a revised estimate**. Include every line to keep. Approve and share the new revision again. In **Compare revision**, check changed, added, removed and unchanged items and the difference including tax. Older copies are marked **Superseded**. A handoff for an earlier revision only records what was shared then.

## 5. Record the customer's decision, line by line

Wait for an answer on this revision. If the customer has yet to decide, leave the form unsubmitted. Once they answer, tick exactly the lines they said yes to. Unticked lines are declined. Complete these fields.

- **Customer who authorized**.
- **Authorization method**: in person, phone, email reply, signed or other.
- **Authorization evidence / reference**: what they said and where, such as `Called 9:40, yes to oil and service`.

For a full decline, leave all boxes clear. Check the name and evidence against this visit before pressing **Record customer authorization**. The estimate table then shows each line as **Authorized** or **Declined**, with the authorized total including tax.

### If the repair changes

A recorded decision freezes that estimate. On the same open visit, go to **Additional scope on this repair**.

- For a new finding, **Prepare an incremental supplement** with only the extra lines and a reason. Earlier declined items stay declined.
- For a different price on work still to do, choose **Change the price of unworked authorized scope**. Check the source estimate, revision, line and quantity. Only an accepted replacement moves those units. A pending or declined change leaves the earlier allowance in place. Work already done keeps its price.
- For a backorder, compare the draft in **Special-order parts** with the current supplement. A newer supplier proposal can supersede a draft. At the same customer price the existing charge remains. A changed price needs a separate decision. Wait for staff to confirm full physical receipt before recording the part, even if the ETA has passed.

Each supplement needs its own shop approval, handoff and customer decision. If another mechanic has used some of the proposed quantity, reload the job and check **Parts & labor**. Revise the proposal for the balance and obtain a fresh decision. For a supplier substitution, return to the backorder to prepare a new draft. Once the repair is complete, use a new visit for later work.

## 6. Record the work and complete the repair

Under **Parts & labor**, pick an **Authorized item**, enter the **Quantity used / hours worked** and an optional **Work note**, and press **Record parts or labor**. Check the estimate and revision above the picker. Each entry links to its own line and shows who recorded it. Each entry must fit within the remaining authorized quantity. Time on a timer does not add an invoice line.

To change the lead after work starts, use **Crew & handoff**. Pause the current lead’s timer, describe the work so far and what remains, then wait for the specialist to acknowledge. **Visit history** distinguishes proposed changes from accepted ones.

Before **Complete repair**, use **Quality & road test**:

1. An owner or admin defines this repair’s pre-work and post-work checks. Mark required and safety-critical items; add named road-test measurements with their units where relevant. Saving a new checklist revision retains the old one and needs fresh results and signatures.
2. The assigned technician records pass, fail or not inspected, evidence/reason, and each measured value in the checklist’s units. Nothing converts units or infers a physical safety result.
3. After a failure, record actual corrective work under **Parts & labor**, link that work and a reason under **Record corrective work for a failed check**, then record the passing retest. The old failed result remains.
4. The technician signs the current checks and work, giving their relevant competence and evidence. A **different** qualified owner/admin then makes and signs the independent quality decision. The owner acts for the missing manager role. Use the owner’s [people routes](/docs/people-and-agents) to invite a second person if needed.
5. Failed or incomplete required/critical checks block Ready. Only an independent owner/admin can select the exact checks to waive and record a qualified safe-to-release decision and reason under **Authorize an exception**. An override does not replace either signature. Review the retained failure, correction, signatures and any override in **Quality history**.

Later actual work, new results, checklist revisions or changed technician assignment makes clearance stale. Inspect and sign the current evidence again. Physical safety decisions belong to qualified people; Mallet does not certify a repair. Once current clearance is complete, press **Complete repair**.

## 7. Invoice and export once

Under **Handover invoice**:

1. **Prepare invoice** builds it from the recorded work at the authorized prices and frozen sales tax rate. Nobody types in a total.
2. **Approve invoice** approves that exact invoice.
3. **Export invoice once** saves the invoice as a CSV, numbered like `M-000001`.

To explain the total, start in **Repair orders** with the invoice number. Under **Handover invoice**, follow the link on each billed line to the exact decision. A supplemental total covers just that change. Adding all approved totals can count replaced units twice. Mallet combines entries for one estimate, revision and line before rounding, and leaves out declined and unused quantities. For example, two entries of 0.25 hours at the original rate make a single 0.5-hour row. Another half hour at a newly accepted rate has its own row.

**Download saved invoice CSV** gives you that saved file every time. **Match estimates to invoice rows** identifies the source of each group. Use `EstimateId` and `EstimateRevision` together. The invoice has its own revision. The unit price, subtotal, sales tax and total columns are named `UnitUSD`, `SubtotalUSD`, `SalesTaxUSD` and `TotalUSD`, and its `Currency` column reads `USD`. It is a plain Mallet CSV, not an import for any particular accounting product, so map it in your own accounting workflow.

## 8. Hand over

The job's **Visit history** lists every step with its time and who did it. The asset keeps the visit; its page shows **Every visit** and **Download service history CSV**.
