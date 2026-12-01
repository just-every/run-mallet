# Backups, updates and recovery

## Inspection email delivery receipts

For confirmed downstream inspection-email status, configure the shop's production Resend sender and create a webhook in that same Resend account for `email.sent`, `email.delivery_delayed`, `email.delivered`, `email.bounced`, `email.failed`, `email.suppressed` and `email.complained`. Set its HTTPS destination to your installation origin followed by `/api/mallet/inspection-report-events/resend`. Store the webhook signing secret privately as `MAIL_EVENT_KEY` using `pnpm exec wrangler secret put MAIL_EVENT_KEY`; paste it at the hidden prompt. Keep the sender's `MAIL_API_KEY` separate. Apply the edition migrations through the normal `rer setup`/deployment path before enabling the webhook. Keys are installation configuration and never travel in product archives.

The endpoint refuses receipts when no verification key is configured. It verifies the original bounded request bytes and requires the configured provider, exact retained provider message ID and exact reviewed recipient. Provider event IDs deduplicate receipts durably. Older deferred/processing events cannot replace a terminal delivery fact. Receipt handling never sends or retries email and never changes an approval. Owner/admin repair pages distinguish submission handoff, development suppression, rate limiting, uncertainty, deferred delivery, confirmed provider delivery and bounce. A provider's delivered event records its delivery claim; customer report views remain separate timestamped observations.

The equivalent SendGrid endpoint is `/api/mallet/inspection-report-events/sendgrid`, with its Event Webhook verification public key in `MAIL_EVENT_KEY`. Correlation deliberately requires the event message ID to equal the stored submission message ID and, when present, the signed delivery claim ID. If SendGrid's event ID differs from its submission receipt, it is refused and delivery stays unconfirmed; reconcile with the provider. Resend is the supported complete signed email-delivery leg. Cloudflare event queue integration, SMS delivery (MSG-001) and report/media retention policy (GOV-006) remain separate gaps. Restores retain historical delivery receipts and statuses but require fresh private provider configuration; restored report bearer links do not regain access.

These steps operate on the local installation in this checkout. Use [Run locally](../RUN-LOCALLY.md) for the full command contract and [Back up, restore and erase](/docs/backup-and-restore) for the owner download door. `rer describe` reports the checkout's actual supported verbs. The pinned CLI does not provide complete remote export/import: a local backup does not back up a hosted shop. Follow the provider's backup procedure for hosted data; do not attempt to recover a hosted shop by importing into the local copy.

## Save a backup

Pause shop activity and stop this installation's dev or preview process before exporting so no writes race the backup. In a foreground terminal, use Ctrl-C. If a detached stop reports an error, repeat it with `--json` and confirm the saved loopback address no longer responds before continuing. In container rehearsals with a process reaper, keep it attached using `rer dev --foreground` so it stays available for the life of the server. Record the source revision (`git rev-parse HEAD`), any local source changes, and the backup date together outside the served app, then export from the checkout root.

```sh
rer export --output exports/pre-update.rer
```

Use a new filename for each backup. Keep the archive and its integrity receipt private, with a separate protected copy outside the checkout. A relative export path must be under `exports/`; an absolute path outside the checkout is also supported. Import requires an owned regular file with mode 0600. Keep a private copy of the installation configuration separately: archives deliberately exclude identities, sessions, agent keys and private settings. Never commit those files or place them in a served directory.

Backups contain every current Mallet product record kind, including mileage, service intervals, declined-work decisions and follow-up, immutable approvals and saved invoice exports, and import originals and journals. Native inspection photo/video originals, prepared shared variants, provenance and upload chunks are included as private D1 product data. Future product records, media and retained provider data inherit OPS-001 portability acceptance before shipping. Backup/restore does not convert historical actor IDs into access rights or broaden an existing approval.

After an erasure, take a new backup and use that instead of an older one. DATA-001's erasure fences remain mandatory; a later journal is not permission to resurrect erased data. Retain the latest erasure evidence with the recovery material. A completely fresh destination cannot discover later source erasures by itself: without that later journal it can accept an older archive. Carry the latest post-erasure backup/journal; do not treat an import without later source evidence as proof of freshness. If the only pre-update backup predates a later erasure, stop and resolve recovery against the current erasure fence before restoring it.

## Update without removing shop data

1. Save the pre-update revision and backup as above, and preserve any uncommitted source changes separately before switching revisions. Keep the original checkout and configuration. Review the new release's migration and compatibility instructions.
2. With the app stopped, fetch the source and switch to the chosen release or commit. Do not change dependency pins independently of that source revision. Then run in the same checkout:

   ```sh
   rer install
   rer setup
   rer dev
   ```

3. Repeated setup keeps the saved owner, data and private settings, and applies the declared migrations. Open the printed `RER_OPEN` link privately on this computer. Check health/readiness, representative repair history, mileage and declined work, exact approvals, saved invoice downloads and import custody before resuming shop activity. Compare product record counts with the pre-update archive, accounting for the release's documented migrations and new audit records created during verification. Compare inspection finding/variant/chunk counts and open the retained original and prepared versions; incomplete uploads remain resumable.

The update keeps the existing owner and accounts. Do not reset the installation, clear database state, rewrite migration history or replace private settings to make an update pass. Setup refusals identify the required repair; follow that repair without discarding shop data. Keep the pre-update backup and source revision until the update is accepted. Review any work recorded after the backup separately before choosing recovery.

## Update a copy with business changes

Keep your business changes on a company branch that shares Git history with the seed. If `origin` is your company's repository, fetch Mallet releases with a separate remote. Set up the remote once from your company checkout.

```sh
git remote add upstream https://github.com/just-every/run-mallet.git
git fetch upstream --tags
```

Before each upgrade, read [CHANGELOG.md](../CHANGELOG.md), stop the app, save a pre-update archive and commit the intended business changes. Keep the company commit ID, the seed version it was based on and the archive together. Store private settings separately. If local setup changed `src/branding.json`, preserve the intended branding in your adaptation before cleaning up the working tree.

Try the merge on a rehearsal branch in a separate directory. The commands use `v0.1.1` as an example target and assume the current branch contains your company changes.

```sh
git fetch upstream --tags
git worktree add -b rehearse-v0.1.1 ../mallet-v0.1.1 HEAD
cd ../mallet-v0.1.1
git merge --no-ff --no-edit v0.1.1
```

Files added under an example or company-specific directory usually merge cleanly. In the `v0.1.0` to `v0.1.1` rehearsal, the Atlas example files and applied `src/branding.json` merged without edits. Run the Atlas register and intake walkthrough on a revision with the customization support described in the example. A separate change to first-run wording in `src/mallet/setup.ts` conflicted with the release's change to allow a pending tax policy. Store customer intake wording in the versioned template. To resolve a conflict, run `git status --short` and inspect both versions of each shared file. Keep the target release's dependency pins and applied migration files together. Bring forward applicable company behavior, including setup defaults and validation. Run `git merge --abort` in the rehearsal checkout if you need to start the merge again. Rebuild generated contract views from `CONTRACT.md` if you resolve a contract conflict. Refresh and check the source lock after the merge using [AGENTS.md](../AGENTS.md).

Rehearse the data upgrade too. In the same worktree, first check out the recorded pre-update commit, install and restore the matching backup into its empty store using the recovery steps below. Stop that app, switch back to the completed rehearsal branch in the same worktree, then run `rer install`, repeat `rer setup` using its saved owner and port, and run `rer dev`. This exercises the new migrations against restored data while leaving the original installation available. Use a separate loopback port if both installations need to run. Check representative records, saved exports and the company's narrower roles before applying the reviewed merge to the stopped company checkout. A merge rehearsal alone does not test migration or recovery.

## Recover the pre-update shop in a fresh checkout

Recover the matching pre-update source revision and pre-update backup together. Running old source against the updated database is not a rollback. Stop further writes in the affected installation and keep it intact for investigation and reconciliation.

1. Obtain a separate checkout at the recorded pre-update source revision, including the owner's preserved source changes if any. Use a new directory and leave the affected checkout untouched. Run `rer install` there.
2. Copy the private backup and latest trusted backup/journal into that checkout's `exports/` directory, as `pre-update.rer` and `latest-journal.rer`, and set both file modes to 0600. When no later backup exists, the source backup is its own journal; once an erasure happens, carry its newer journal instead. Restore while the destination contains no shop records:

   ```sh
   rer import --input exports/pre-update.rer --journal exports/latest-journal.rer --yes
   rer setup
   rer dev
   ```

3. Setup establishes fresh native owner authority and private configuration for the recovered installation. Use the same shop owner's account unless a different owner is intended; the restore acceptance journey uses a separate owner to prove the authority boundary. Select a free local port with `rer setup --port N` if the CLI reports an origin conflict. Reconnect providers through their normal approval doors when needed; never copy sessions or keys out of the archive.
4. Before accepting recovery, compare record counts by kind and media counts with the archive, open the original approvals and saved invoice exports, check mileage/declined-work history and import originals, and finish a restored open repair using the recovered installation's authorized operator. Inspect quality checklist versions, failures, corrective work, sign-offs and overrides as well. If the archived technician identity has no destination authority, the current owner uses **Take over this repair’s technician assignment**, with a reason. Original work/results/signatures retain their historical actors; the owner becomes the current technician and clearance becomes stale. The owner must inspect/retest and sign current work as technician, then obtain a different current owner/admin's independent quality sign-off before completion. Verify source sessions and agent keys confer no restored authority. The integrity checks and erasure fences must succeed; do not bypass a refusal. Reconcile any activity after the pre-update backup before resuming operations.

An import refusal for existing records means the destination is not empty. Choose another fresh checkout; never reset the original shop to recover. Retain both checkouts and the private evidence until the owner has accepted the recovered shop.


### Intake custody and unlock material

Condition and custody receipts, checklist comparisons and value-free access audits travel in workshop archives. Typed signatures acknowledge the exact saved checklist and consent text; they do not verify a customer's identity. Before/after evidence uses the private inspection media store. A comparison records custody evidence only, not collection or payment.

Temporary unlock material is different: only the current owner may store or reveal it after explicit customer consent for a named purpose, with a lifetime of at most 24 hours. Each value is encrypted with its own random data key. The data key is wrapped by the dedicated managed INTAKE_VAULT_KEY setting and kept in the private INTAKE_VAULT R2 bucket, outside D1 Time Travel and all product archives. Purging destroys that key before deleting ciphertext, so restoring an older database cannot recover a purged value. End the purpose immediately when unlock work finishes; expiry removes the ciphertext on the scheduled sweep or next vault/custody request and expired values cannot be revealed. Never copy or back up the key bucket. End active purposes before rotating INTAKE_VAULT_KEY; SESSION_SECRET is not a vault key. Upgrading from session-key encryption makes legacy active secrets unavailable; obtain fresh consent and re-enter them. The owner can start a customer erasure request from custody by destroying all unlock material across that customer account’s assets and visits; other repair records are retained. GOV-006 inherits the same immediate purge when full customer erasure ships. Purposes and reveal reasons containing the entered unlock value are refused; reveal reasons are audited without values. Recovery retains non-secret receipts and audit history but requires fresh customer consent and fresh unlock material. Do not put passwords or unlock codes in ordinary notes, damage descriptions, photos or receipts.


### Warranty and documented handover

The Warranty & comeback work link keeps saved shop-declared coverage terms, the original invoice and paid-tender evidence, installed supplier lot/serial, human coverage decision, separate no-charge repair, actual costs and externally evidenced supplier/OEM claim history. A prepared claim is not a submission; credited amounts are reporting evidence, not accounting postings. The original invoice and saved export stay unchanged.

Document handover uses the existing collection command with stronger checks: current independent quality clearance, latest signed custody comparison, mileage-out, staff collector check, customer-authorized delegate evidence where needed, warranty advice and a printable receipt. Every processor-backed collection rereads captured, paid, unrefunded USD evidence from Stripe. Configure the shop-owned STRIPE_SECRET_KEY as a private Worker secret; never put it in source or product data. The intent must carry metadata mallet_invoice_id equal to the exact Mallet invoice ID. The check reads evidence only and creates no charge or refund. Disputed charges are refused; production installations also refuse test-mode receipts. Captured funds are not proof of a bank payout. Provider failure or refunded funds blocks processor-backed release. Staff-recorded cash, check or other tender covering the exact invoice revision can open handover, labelled “Tender recorded by staff; Mallet did not verify funds”; checks also say “not cleared”. Owner-approved account-terms handover is inherited by AR-001/FLEET-001 when both ship; until then the owner exception remains.

Only the current owner can explicitly permit release without verified settlement, with a reason bound to the exact invoice and expiring after 24 hours. The receipt preserves the exception and never calls it payment. Release may end the shop’s possessory lien; state-rule storage and liens remain RETURN-002. Customer-granted delegate authority is job-scoped and revocable. Staff check the actual collector in person without storing identity documents; Mallet does not verify identity. The receipt can be printed or saved from the private staff page; no customer message is sent automatically. Historical collections remain observations, not retroactive settlement or custody certificates. New documented handover ends and removes temporary unlock material; it cannot be recreated after release.


### Versioned customer intake forms

Configure vehicle/device templates from Condition & custody. Publish stable custom field keys, required choices, exact diagnostic fee and storage/teardown terms. Issuing a customer link freezes that version and the visit recipient; creating the link sends no message. Share the one-time displayed private link directly with the customer. It expires after seven days and can be revoked from the custody page. Anyone holding that scoped bearer link can use it; no customer identity verification or account authority is inferred.

Customers can save a draft and sign on a phone. A missing required field keeps all valid answers and lists what is missing. Signing records the exact template, answers, typed name, electronic-terms/copy consent and receipt checksum. It authorizes neither additional repair work nor a payment charge. Before signing, the customer sees paper-copy rights and its zero fee, withdrawal/effect and intake-only scope, the required browser/email/save/print software, and how to correct their email. A corrected email requires revoking the old link and issuing a replacement with the reviewed copy email; an issued or signed form is never rewritten. Templates can require separate liability, device data-loss/backup and storage-charge acknowledgments. Missing acknowledgments keep the saved draft. The signed page and HTML download are readable and printable with the exact terms, answers, ticks, typed name, UTC time and checksum. JSON is separately downloadable and attached to the readable text/HTML email. Opening the signed copy records demonstrated access to that hash; it never verifies identity. A single email-copy claim is saved before calling Base mail. A crash or uncertain result is not automatically retried; the signed copy remains on the link and in staff retrieval, and the shop can provide a paper copy. Development mail is honestly marked not sent. New template versions never alter issued or signed terms. Archives retain templates, drafts, signed receipts and mail outcomes while excluding bearer-link credentials; restored staff retrieve the historical signed copy with fresh native authority.


### Counter and after-hours requests

Open Repair orders → Counter & after-hours check-in queue. Publish an intake template and configure shop sales tax first. Create one private check-in link per customer; share it directly or open it on the counter tablet. An after-hours customer can complete it on their phone before the advisor arrives. Each link accepts one request, expires after seven days and can be revoked. The entered name, contact, vehicle and key drop are customer reports until staff verification. Never put unlock codes or identity-document copies in the form.

The customer reviews the tax-inclusive diagnostic total and exact template terms, checks any separate acknowledgments and signs diagnostic-only and electronic-receipt consent. Keep the printable queue receipt; no email or payment is sent. Submitting twice returns the same receipt and creates no booking or repair authority.

At the counter, verify contact and the physical vehicle identifier, match its existing record (create or correct the vehicle first when needed), record the received physical keys, choose a free bay/technician/time, then explicitly confirm both booking and diagnostic spend. A changed diagnostic tax or total requires a new link and consent. Only then does Mallet create the visit and its diagnostic-only authorization. Requested repairs and teardown still require separate estimate authorization. Archives retain the request, signed terms and confirmation; restored installations do not inherit customer bearer links. This conservative privacy/identity/consent policy remains pending ct under mallet-checkin-consent-c23.


## Resource calendars and cancellation waitlists

Open Repair orders → Online appointments → Resource calendar and waitlist. Owner/admin add named bays, lifts and loaners, record native staff qualifications, set the shop timezone and enter absences or maintenance. Day/week views display recorded reservations in that shop timezone, including daylight saving labels. No recorded reservation is not a promise that the shop is open: online appointments still use published opening windows, skills, duration and lead time. Existing work is retained when a resource or qualification changes; new booking and approved moves check current capacity again. Historical free-text repair assignments remain readable with their existing identity boundary.

Recurring reservations are finite weekly dates, not an unbounded background job. Enter each start and end with seconds and its actual UTC offset; the server checks the selected IANA zone and rejects nonexistent local times, wrong offsets and departures from the same weekly wall time. The calendar shows the entire series and a reasoned cancellation preserves its history. Dispatch proposals reserve nothing until a person approves the current plan; approval checks bays, staff, lifts, loaners, qualifications, absences and recurring reservations again.

Record a waitlist request only after the customer explicitly requests that service, date interval and cancellation-offer email. Keep the customer's permission evidence. Cancellation, including cancellation of a previous offered appointment, selects the earliest matching eligible request and atomically reserves an ordinary tentative appointment for the published service's hold duration. Existing source/email limits apply. After cancellation reserves the time, an owner/admin explicitly chooses Email this cancellation offer. Cancellation alone sends nothing. One durable mail claim precedes a private management link and a provider call; development suppression, rate limiting, failure and uncertainty never trigger a retry. The customer confirms or cancels that appointment alone. No repair or payment is authorized. Expiry frees capacity without sending another offer; staff explicitly choose Offer next waitlisted customer. All histories archive; customer bearer tokens and provider configuration do not. This conservative waitlist default awaits ct approval under mallet-calendar-waitlist-c25.

### Cited quality pattern approvals

Open Warranty & comeback work on a repair to inspect its quality pattern packet. Matching uses the normalized recorded symptom and the same catalog item, supplier and marked lot across distinct original repairs. A match is an observation for a technician, never a diagnosis or safety clearance. Rejecting or retaining an association requires a reason and appends history without changing the coverage decision. An owner or admin may inspect the private packet; ordinary staff and agents cannot.

The authenticated command door also accepts `warranty.patternAction` for an explicit manager approval of a `customerClaim` or `correctiveAction`. Supply the current `warrantyId`, `version` and packet `sourceKey`, plus `kind`, `reference` and a nonempty `reason`. Retrieve the current packet from `/api/mallet/warranty-patterns/<warrantyId>` before each approval. An intervening cited-source revision requires fresh review. The response and later packets retain the approved action, exact member identifiers, source revisions, actor and time. These approvals neither execute corrective work nor submit a claim, send a message, clear a repair or post accounting entries. Existing warranty coverage and supplier claims keep their separate explicit approval commands and constraints.

Archives preserve these human decisions and identifier-only citations as warranty history. Restoration grants no source session or agent authority. Customer erasure removes eligible mutable identity and media under the existing custody rules while retaining financial and authorization history; citations contain no copied customer or media snapshots. GOV-006 retains its separately stated pending retention-policy ruling.
