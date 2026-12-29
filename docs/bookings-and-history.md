Every vehicle, bicycle or device in Mallet keeps all of its visits. Bookings are checked against your bays and technicians so two jobs never claim the same bench at once.

## Times

Booking times are written with their UTC offset, for example `2026-10-19T09:00:00-04:00` for 9 am in Columbus, Ohio, during daylight saving time, or `2026-10-19T09:00:00-07:00` in Los Angeles. Mallet stores the exact moment in UTC and shows it in your browser's time zone. A job might show `Oct 19, 9:00 am – 10:00 am EDT`.

In **Repair orders**, the start and end can have different UTC offsets if the clock changes during a visit. In New York on November 1, 2026, `1:15 am UTC−04:00` (EDT) comes an hour before `1:15 am UTC−05:00` (EST). Without local browser formatting, those starts appear as `5:15 am UTC` and `6:15 am UTC`. If the paper record uses a different time zone from your browser, compare both times in UTC.

A booking must end after it starts and last no more than seven days.

## Bays and technicians

**Bay** is free text: `Bay 2`, `Bench 3`. **Technician** is a list of the workshop's people, owners, admins and members, including those invited who have not yet signed in. Choose a person and Mallet saves their operator ID, so a member sees that job and can record its work, and shows their name on jobs, dispatch plans and the workshop list.

Mallet refuses a booking that overlaps another open job in the same bay, or with the same technician. It shows each clashing visit with a link, and **Back to the booking form** returns you to the form with what you entered. Completed and invoiced jobs no longer block anyone.

The bays at the top of the **Board** show recorded work and running timers. During a booked visit that has not started, the bay shows **Reserved** with its technician and times. If an earlier repair in that bay is paused or running over, both appear, each with its own link. An open board follows the booking times by itself.

Over the API a technician is an operator ID; see [People, roles and agent keys](/docs/people-and-agents).

## Every visit

The asset's page lists **Every visit** with its status:

| Status | Meaning |
| --- | --- |
| `booked` | Booked in, not started. |
| `working` | Parts or labor have been recorded. |
| `completed` | The repair is done and ready to invoice. |
| `invoiced` | The invoice has been exported. |

**Repair orders** lists open jobs first, earliest start first. Invoiced visits follow, most recent first. An advisor can also search by invoice number. Follow **Visit history** to compare revisions and check the decisions, or **Handover invoice** to trace billed quantities to their estimate lines.

Booking another visit keeps the earlier ones. **Download service history CSV** downloads the asset's whole history: every visit and every recorded step.

### Find a quantity from an earlier visit

1. In **Repair orders**, match the asset identifier, bench and start time, including the date and UTC offset. If the hour repeats and your paper record has no offset, confirm which start it means. Choose **Visit history** on the matching row. The title opens the full job, with a dated **Visit history** link near the top.
2. Check the job and start time above the history. The events belong to one visit. To switch visits, follow **Every visit** for the asset and match the other start time and offset. If this is the only visit listed, you may still see several revisions of that job.
3. Within a visit, open a **superseded** revision to compare it with the next one. Match the revision and line number when part names repeat. **Removed** and **Added** are separate lines, even if the names match. Only **Changed** pairs a line’s before and after quantities.
4. Follow the **current** revision to read its numbered items. For example, if line 1 changed from 2 mounting brackets to 4 and line 2 still lists 7, the current quantity on line 1 is 4. An estimate quantity does not tell you how many were fitted.

**View superseded revision** opens the old list in a new tab. Close it to return to the comparison. Choose **Visit history**, then **Back to job** to return to the same repair.

## Dispatch changes

An agent can prepare a change to a job's bay, technician or time, with its reason. It appears on the job under **Prepared dispatch plans**. A pending proposal leaves the original booking in place. **Approve dispatch plan** checks that the job is unchanged, has no recorded work and the bay and technician are still free. A booking end is separate from any promised pickup time.

Once work is recorded, use **Crew & handoff** to change leads. Pause the lead’s timer, select **Hand off this repair** and record what has been done and what remains. The receiving technician must acknowledge before responsibility changes. Review the receipt and each person’s work entries. A change of lead requires current quality signatures before completion.
