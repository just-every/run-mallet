A Mallet workshop archive holds portable product data and restores it into a fresh installation on another computer. For a spreadsheet copy of your current register, open **Customers → Download full asset register CSV** as owner. It includes every asset, regardless of the current search or page, with IDs, contact details, specifications, current service location and visit counts. Mallet restores from `.rer` archives. The CSV is a reporting download. Spreadsheet-sensitive values receive a leading apostrophe in the CSV and are preserved exactly in the archive.

## What a backup holds

Workshop records include assets, jobs, estimates and their frozen approvals, authorizations, recorded work, invoices and their saved CSVs, the original files from any move-in, and private inspection findings, original/shared photo and video bytes, provenance and resumable upload chunks. It leaves out sign-in identities, sessions, agent keys, customer access links, private settings and temporary unlock material. For an adapted installation, retain the exact source commit and business configuration alongside the private archive. Published intake templates are workshop records. Source settings like the brand and the register field label come from the checkout. [Recovery inventory and steps](https://github.com/just-every/run-mallet/blob/main/docs/operations.md#recover-the-pre-update-shop-in-a-fresh-checkout)

The `.rer` file is newline-delimited JSON. The opening manifest lists the included tables, row counts, objects and payloads. The following parts carry rows and original bytes, and the closing record carries checksums. For a data handoff, give the receiving team the intact archive and the recorded source revision. Use `rer export --json` to capture the inventory and integrity result, and confirm it by restoring and re-exporting from an empty checkout. Keep all of this private because the archive contains customer details.

## Download a backup

The owner can open **Data & access → Download workshop backup** to save `workshop.rer`. Your browser chooses where to save it and may use broader file permissions. Before you can import it, move it into the folder's `exports/` directory and set its permissions.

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

1. Obtain a fresh checkout at the saved source revision, including business settings. Keep the original installation available.
2. Run `rer install` in the destination. Put the archive and the latest trusted archive to use as its erasure journal in `exports/`, both with mode 0600. If your backup is the latest trusted archive, use its path for both flags. Git ignores the default `exports/` directory.
3. Import, set up the destination owner and start the app.

```sh
rer import --input exports/workshop.rer --journal exports/latest-journal.rer --yes
rer setup
rer dev
```

`rer import` has two path rules. The file must be a regular file you own with mode 0600, or it stops with `Input must be an owned regular private file (0600)`. Use paths inside the `run-mallet` folder, such as `exports/workshop.rer`, for `--input` and `--journal`: an absolute `--journal`, or any path containing `..`, stops with `Path must be a contained checkout path without traversal`, which does not say which argument it means.

Mallet refuses to import into an installation that already has workshop records. After setup, confirm the new owner at `/setup`. Compare a re-export of the register and check representative jobs, approvals, saved invoices, intake receipts and retained originals. Moved-in records stay usable by the new owner, including their journals and undo. Recreate user access and provider connections separately.

## Erase an unused vehicle

The owner can erase a vehicle that has never had a visit, for example one added by mistake or brought in by a move-in that a customer asked you to remove. Open the vehicle, type `ERASE` under **Erase unused vehicle** and press the button. Mallet removes the vehicle and the personal data imported with it.

A vehicle with visits keeps its service and financial history.

## Backups made before an erasure

An older backup still contains what you erased. Mallet refuses it when the destination has evidence of a later erasure. After erasing, download a fresh backup and restore the records that the workshop kept.

If you try the older backup with the later one as its erasure journal, the import stops and restores nothing:

```sh
rer import --input exports/older.rer --journal exports/after-erasure.rer --yes
```

It exits with code 4 and reports `restore_refused` with the reason `erasure_epoch`. That is the safeguard working. A destination that already knows the later erasure refuses the old archive too. A completely fresh destination has no later source history unless you carry it: without the later journal it can accept the old archive and resurrect erased data. Always retain and carry the latest post-erasure backup/journal; importing an older archive without it cannot establish freshness.

On a fresh local installation, the owner can choose **Restore a workshop backup before finishing setup**, select the workshop archive and supply the latest archive as its erasure journal. If later evidence is unavailable, the owner must explicitly choose unverified recovery; success is labelled **Erasure history unverified**. A supplied known later erasure still refuses the old archive. Native API results carry the same notice. The CLI prints its conditional “if no later source evidence was supplied” reminder even when you pass a journal. A stale archive with a supplied later erasure exits with `restore_refused`. With a successful import, keep the archive and journal you actually used together.
