# Adapt Mallet for your business

Launch your checkout with [the local instructions](RUN-LOCALLY.md) and finish
owner setup before changing it. Use a fresh checkout with synthetic records
when translating a workflow to a different line of business.

## Choose your settings

| Change | File | What it controls |
| --- | --- | --- |
| Installation name and accent | `src/branding.json` | The shared Lobby, sign-in, owner setup and app frame. RER setup uses these values as defaults for `APP_NAME` and `PRIMARY_COLOR` and writes its answers back here. |
| Workflow wording | `src/mallet/profile.json` → `copy` | Lobby purpose, register labels, record forms and booking labels. The default strings and accepted keys are in `src/mallet/profile.ts`. Keep `{deployment}` in a custom Lobby purpose so the installation name can be substituted. |
| Register-focused home | `src/mallet/profile.json` → `registerHome` | Opens the register after sign-in, uses the record and booking labels in navigation, and presents a simple booking detail. It skips the automotive tax form during first-run setup. |
| Optional register category | `src/mallet/profile.json` → `category` | Add a `label` and a list of unique `options`. The `asset.create` and `asset.update` commands accept the selected option as `category`. Earlier records can stay unclassified. |
| Booking length | `src/mallet/profile.json` → `defaultBookingMinutes` | A positive whole number of minutes, up to seven days. `job.book` fills an omitted or empty end time using the start time and this duration. An explicit end time takes precedence. The existing resource and operator overlap checks still apply. |

The profile is local source configuration, so restart `rer dev` after editing
it. The committed empty profile uses the original Mallet workflow. Keep the
profile files on your business branch if you want to reproduce the same
installation elsewhere. Keep private inputs in the RER settings files
described in [ONBOARDING.md](ONBOARDING.md).

## Follow the data

The signed-in register is at `/app/customers`. Its search takes `?q=` and
matches substrings in the name, email, record title, identifier and
configured category, case-insensitively. It only searches records the
signed-in operator can already see. The separate account search at
`/app/accounts` has its own index and pagination.

Open a record to see its category and download its existing history CSV.
The CSV reports the current category in a column named by the profile.
Each new booking preserves the category at booking in the booking detail
and in the CSV's Details column for that event. Use the native `.rer` backup
to move records between installations. It restores both saved categories,
even when the destination uses different options. The history CSV is a report
and the move-in import expects its own source formats. Changing the profile
does not backfill old records.

Mallet stores a register entry as an `asset` and a booking as a `job`.
Mallet's auth, command routes, D1 state and booking guards are shared with
the repair workflow. The profile configures the register and its booking
journey. The repair, inventory, invoicing and public booking flows still
use their Mallet workflows. Role names are display labels and do not
change permissions.

## Verify the change

Stop the app before running verification. Run the example's end-to-end
HTTP test and the seed's local verification target from the checkout root:

```sh
node --test tests/profile.test.mjs
SEED_VERIFY_SHARD=local rer verify
```

Run verification against the generic checkout. The profile test bundles
the example separately and exercises the real setup, register, booking
and export routes on an isolated local store. The `local` target runs
source, type, build and runtime checks, plus RER's usual checks on the
build output. The full verification plan also includes integration
journeys that obtain Pier and Crank source.
