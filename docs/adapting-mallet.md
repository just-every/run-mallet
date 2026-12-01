# Adapt Mallet for a business

Start with [the local launch](../README.md#start-mallet). Use a separate checkout
or worktree when trying an example so it gets its own local owner and database.
Start RER from that checkout's root.

```sh
git worktree add --detach ../mallet-business HEAD
cd ../mallet-business
```

## Branding and customer wording

Set the installation name and six-digit hex color in `src/branding.json`.
For a new owner you can also set `APP_NAME` and `PRIMARY_COLOR` through the
[setup manifest](../ONBOARDING.md#edition-owned-inputs). Setup uses the source
branding as its default and saves the chosen values to the same file.

The installed lobby, sign-in, first-run setup and app shell use that name and
color. To change the mark, replace the artwork in `public/brand/`. The public
marketing site in `src/site/` has its own Mallet copy and is separate from the
installed app.

Set `customerEstimate.title` and `customerEstimate.introduction` in
`src/mallet/profile.json` to use your words in the printable estimate and
customer approval email and page. The approval form still records the customer's
decision against the exact estimate revision.

## Equipment category

Set `equipmentCategory.label` and `equipmentCategory.choices` in the same
profile to add one optional category to equipment assets. In **Customers**,
choose **Equipment** before adding an asset. The create and edit forms show
the choices. The register displays the saved category and searches it by
case-insensitive substring, alongside customer name, asset label and identifier.
**Download asset register CSV** gives owners and admins the customer name,
asset label, identifier, category and visit count for each matching asset.
Mallet imports complete installations through its [backup format](backup-and-restore.md).
The register CSV is a report with no matching importer. It leaves out customer
email, asset type and specifications, and the underlying visits and their history.

The command API accepts an optional `category` string on `asset.create` and
`asset.update`. An omitted value preserves the saved category on equipment.
An empty string clears it. Values are stored with the asset and copied into
new visit snapshots. Existing records without the field display a blank
category. Keep the choice strings stable because they are stored values.
Retired choices remain readable and can be preserved when editing older assets.
Native backups retain it on assets and visit snapshots, even if the
destination has different choices or has disabled the category.

This search is the Customers asset register. The indexed **Customer and fleet
accounts** page and service-history CSV have their own search and export formats.

## Book visits for your team

Set `visitBooking.resources`, `resourceLabel`, `assigneeLabel`,
`requestLabel` and `timeExample` to configure **Book in a visit** on an asset.
The form requires a selection from those resources and an active assignee.
Invite the people who lead the work using
[Mallet's people roles](../README.md#people-and-agent-access). Once a person
accepts, they appear in the booking form.

Resource names are stored as `bayId` and the assignee is still an operator ID.
Mallet checks overlaps for both. The `job.book` command accepts a configured
name with an active operator or an existing registered calendar-bay ID.
Keep resource names stable across bookings. If you also use the resource
calendar or online appointments, use registered bays consistently for shared
capacity. A free-text name and a registered bay ID are different resources.

## Verify an adaptation

Try adding an asset, finding it by the new category, downloading the filtered
CSV and booking a visit. Open the printable estimate and check the customer
approval copy. [The Fernleaf example](../examples/fernleaf-field-services/)
includes a repeatable local journey.

Stop the app before running the source and core verification checks on the
seed. To check an edition lock in your adapted checkout, review intentional
source differences with `node scripts/edition-authoring/cli.mjs changes`, stage
new source files and regenerate with `node scripts/edition-authoring/cli.mjs lock`.

```sh
rer check --profile first-party
node src/base/contract-docs.mjs check
node scripts/edition-authoring/cli.mjs check
SEED_VERIFY_SHARD=core rer verify
```

The core shard covers the main build and runtime checks using the Mallet
checkout. Full `rer verify` also runs other shards, including the Pier and
Crank journeys that fetch pinned external repositories.
