# Mallet: agent instructions

Mallet is a Run Edit Run seed at just-every/run-mallet with the run site run-mallet.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Work on Mallet

Use [ONBOARDING.md](ONBOARDING.md) and [RUN-LOCALLY.md](RUN-LOCALLY.md) for
the setup manifest, private deployment inputs and supported commands. In the
private answers file, use `OWNER_EMAIL` for the owner and `company` for the
shop's name, time zone and public details. `src/first-run.json` takes optional
`about`, `offers` and `hours`. Use day keys `mon` through `sun` with
`HH:MM-HH:MM`, a list of ranges, or `closed`. Verify the public shop page at
`/` and sign in to the Shop Board at `/app`. See [ADAPTING.md](ADAPTING.md)
for register and booking defaults.

For HTTP-001, enforce native owner/operator sessions and current permissions
inside each private HTTP handler and Start server function. Keep secrets in
server-only modules. Keep Queue/Cron handlers and named Worker exports in
`src/server.ts`. Development mail is suppressed.

Read [agent-door.md](docs/agent-door.md) and `agent-surface.json` before
changing AGENT-001. Check live grants and sponsorship. Preparation leaves
approval, consent, sharing, payment and invoice export with the native person
doors. Preserve exact estimate revisions and their recorded customer consent
under EST-001.

For TAX-001, leave sales tax pending when the owner has no policy. The Shop
Board, customers and bookings still open. Ask the owner to save the rate and
parts/labor taxability at `/app/tax` before new estimates or invoices. Existing
financial records retain their saved amounts.

Use the signed-in import review under IMPORT-001. Follow DATA-001 and OPS-001
for exact exports, fresh-owner restore and erasure history. When changing the
contract, regenerate the derived documents, check them and refresh the source
lock with `node scripts/edition-authoring/cli.mjs lock`.

Lander-Regenerate: node src/base/contract-docs.mjs write
