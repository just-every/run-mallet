Your workshop lives with you, so the backups are yours too. Mallet makes one file that holds the whole workshop, and restores it into a fresh installation on any computer.

## What a backup holds

A backup holds your workshop records: assets, jobs, estimates and their frozen approvals, authorizations, recorded work, invoices and their saved CSVs, issued fleet statements and their retained repair evidence, the original files from any move-in, and private inspection findings, original/shared photo and video bytes, provenance and resumable upload chunks. Fleet statement downloads use the restored installation’s address for repair and evidence links. It leaves out sign-in identities, sessions, agent keys and private settings: the installation you restore into has its own owner and its own keys.

Set up the public shop profile on the destination separately. A workshop backup
preserves published booking services and appointments. The public profile and
its setup history belong to the installation and are excluded from the archive.

Each saved VIN lookup travels with its vehicle, including the staff-reviewed specifications, original NHTSA vPIC response and lookup time. A lookup still awaiting review exists only in the registration form.

Retail backups preserve receipts, original tender and credit references, traced stock movements, cashier drawers, counted cash and checks, and printable deposit batches. A recovered closed drawer retains the original cashier and amounts. A drawer that was open at backup time stays in the archive as history under the original cashier. The new owner opens a fresh drawer.

The backup also holds every saved repair-status template version, exact approved status emails, permission and withdrawal evidence, provider outcomes and pickup tasks. Declined-work emails retain their wording and outcome with private booking and withdrawal links replaced by `[private link]`. Repair-status and declined-work sending authority belongs to the originating installation. Restored pending approvals and incomplete claims remain historical records. They generate no email, provider outcome or pickup task.

Workshop backups include issued daily close snapshots and their separately recorded corrections. The restored owner can download the original snapshot from **Repair orders → Daily shop close**. Customer data packages include the relevant close entries and corrections for that account. The complete daily close and workshop totals are available in the owner’s workshop backup.

It also keeps Mallet label codes, counter print jobs and their recorded outcomes. Existing labels resolve to the same repair or part after restore. A pending attempt opens for staff review and printing still requires the browser print dialog.

It also retains tire fitment in stock catalog history and the selected SKU, declared fitment and placard ratings on each saved tire quote revision.

The backup includes recorded payment evidence, including the check number, payer, bank and date supplied at pickup. A returned-check entry, any observed clearance, and the original handover receipt are retained as separate records. The restored balance uses the original invoice due date.

Service reminder intervals, completion records, opt-outs, exact email approvals and outcomes travel with the workshop backup. Mail authority is installation-local. Restored approvals are available as history.

Optional equipment categories are stored on assets and in each visit's asset
snapshot. The archive preserves both values, including retired choices, so a
later change to an asset's category leaves earlier visits intact. Set the
destination's category choices in its own business profile.

Fleet maintenance agreements include the enrolled account and vehicle IDs, fixed fee, covered service, monthly visit allowance, draft history, repair-order redemptions, and enrollment and cancellation attribution. A draft is an internal billing review record. Customer data exports scope agreement history to the account enrolled in the plan, including merged accounts. A vehicle transfer preserves its existing redemption under the original agreement. If an unused vehicle is erased, the agreement keeps its former roster ID as part of the retained billing history.

Inspection reports, email delivery history and signed estimate receipts also survive restore. Inspection and signing links require token digests stored only in the issuing installation. Use the restored repair order to retrieve its signed receipt.

Keep backups private. They contain your customers' names and contact details.

Backups retain reviewed inspection reports and their question threads, including draft citations and approved replies. On restore, staff can read the historical thread. Customers need a new private link, which starts a new thread. The owner’s customer export includes the thread, and eligible personal-data erasure removes it.

Tekmetric move-in backups carry searchable repair history and exact source JSON,
including fields outside the history view. A post-erasure backup carries the
withdrawal record for an affected file and excludes its original bytes.

Vehicle recall references retain the selected NHTSA campaign, model year, make, model, source URL, retrieval time and staff attribution with the repair order.

## Download a backup

The owner can download one at any time from **Data & access**: press **Download workshop backup**. You get `workshop.rer`. Your browser saves it outside the `run-mallet` folder, readable by other users. Before you can import it, move it into the folder's `exports/` directory and make it private:

```sh
mkdir -p exports
mv ~/Downloads/workshop.rer exports/workshop.rer
chmod 600 exports/workshop.rer
```

Or, from the `run-mallet` folder, stop Mallet and export with `rer`:

```sh
rer dev --stop
rer export --output exports/workshop.rer
```

## Restore on another computer

Restore goes into an empty installation, so nothing already there is overwritten.

1. Run `rer install just-every/run-mallet` on the new computer. Enter the new `run-mallet` folder.
2. Copy the latest private backup into `exports/`. Check the file before importing. Local import starts immediately without a confirmation prompt.
3. Restore before the first sign-in, then set up the new owner and start Mallet.

```sh
rer import --input exports/workshop.rer
rer setup
rer dev
```

`rer import` has two path rules. The file must be a regular file you own with mode 0600, or it stops with `Input must be an owned regular private file (0600)`. Use paths inside the `run-mallet` folder, such as `exports/workshop.rer`, for `--input` and `--journal`: an absolute `--journal`, or any path containing `..`, stops with `Path must be a contained checkout path without traversal`, which does not say which argument it means.

Mallet refuses to import into an installation that already has workshop records, even with `--yes`. Moved-in records stay usable by the new owner, including their journals and undo.

## Erase an unused vehicle

The owner can erase a vehicle that has never had a visit, for example one added by mistake or brought in by a move-in that a customer asked you to remove. Open the vehicle, type `ERASE` under **Erase unused vehicle** and press the button. Mallet removes the vehicle and the personal data imported with it.

A vehicle with visits keeps its service and financial history.

## Backups made before an erasure

An older backup still contains what you erased, so Mallet will not restore it. After erasing, download a fresh backup and restore from that one: it holds everything the workshop kept, without the erased asset.

If you try the older backup with the later one as its erasure journal, the import stops and restores nothing:

```sh
rer import --input exports/older.rer --journal exports/after-erasure.rer --yes
```

It exits with code 4 and reports `restore_refused` with the reason `erasure_epoch`. That is the safeguard working. A destination that already knows the later erasure refuses the old archive too. A completely fresh destination has no later source history unless you carry it: without the later journal it can accept the old archive and resurrect erased data. Always retain and carry the latest post-erasure backup/journal; importing an older archive without it cannot establish freshness.

On a fresh local installation, the owner can choose **Restore a workshop backup before finishing setup**, select the workshop archive and supply the latest archive as its erasure journal. If later evidence is unavailable, the owner must explicitly choose unverified recovery; success is labelled **Erasure history unverified**. A supplied known later erasure still refuses the old archive. Native API results carry the same notice; the CLI emits a reminder that freshness depends on the latest trusted source journal.

## Business access after recovery

Restore into an empty destination. Preserve unexpired agent access denials for the same installation. If a backup predates a denial, keep Business bearer access closed until you restore the newer denials or they expire. Installer grants stay on the issuing installation.
