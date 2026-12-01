# Atlas Robotics

Atlas is a fictional 120-person Berlin startup that ships warehouse robots. Its service team supports the robots by serial number and needs to know which warehouse to coordinate with. Field technicians work assigned service visits. Service advisors own approvals and the customer handoff.

## Activate in a company checkout

From the checkout root, follow [the usual setup](../../RUN-LOCALLY.md). Before the first setup or while the server is stopped, apply the two source settings.

```sh
cp examples/atlas-robotics/branding.json src/branding.json
cp examples/atlas-robotics/register-settings.json src/mallet/register-settings.json
rer dev
```

The branding file supplies setup's application-name and color defaults. The name appears in the workshop and in customer intake. Setup and customer intake use the brand color for their actions. Refresh the source lock with `node scripts/edition-authoring/cli.mjs lock` and commit it with the two applied files on your company branch so a recovery checkout gets them. The stock checked-in register configuration leaves the extra input hidden. With Atlas settings, go to **Customers → New repair order**, choose **Equipment** and enter a serial, a model, a customer copy email and a **Warehouse deployment site**, for example `BER-Marienfelde Hall 2`. The field stores the current site on the asset. Booked visits keep the site they were booked with. The Customers search matches the current site, and the owner's full register CSV exports it under the stable **Service location** header.

## Publish the customer workflow

As owner, visit **Customer intake forms** from a repair's **Condition & custody** page and open the template editor at `/app/intake-templates`. Use [intake-template.json](intake-template.json) for the name and terms, select **Device**, leave the fee at zero under the example support agreement, and enter the required custom field below.

```text
isolation_contact | Warehouse contact for battery isolation and handoff | required
```

The JSON object is also the input to the existing `intakeForm.publish` command. Publish once and choose that template when creating the repair's private customer intake link. The link shows Atlas's name, green actions and robot service terms. Customers can save a draft and must name a handoff contact before signing. The receipt freezes the terms. It records the contact for a technician to coordinate with. Confirm isolation on site using the team's existing procedure.

This example uses Mallet's current USD estimate and invoice model. You can leave Shop tax pending for the intake alone. To rehearse authorized technician work in a disposable installation, save a synthetic test tax rate in **Shop tax** first. Mallet requires a saved policy to prepare an estimate, which the owner must approve and record as customer-authorized before the technician can record work. Use the company's own accounting workflow for Berlin billing.

## Staff, exports and upgrades

- Use [People](../../docs/people-and-agents.md#invite-your-team) to invite a member. For a local rehearsal, invite `nina@atlas.example.test` and open Nina's local sign-in before booking. Select Nina on the visit and book a second visit for the owner. Return to Nina's separate browser context and check that she sees her assigned job and can save work there. Check that she cannot access the owner's job or export the register or workshop archive.
- Use the [portable archive](../../docs/backup-and-restore.md) for the data handoff and the register CSV for a spreadsheet. Restore the archive with both source settings present. The intake template and asset values travel in the archive. Invite operators again if they need live access in the recovered shop. Historical assignments keep their original operator IDs.
- Follow [the company-branch upgrade procedure](../../docs/operations.md#update-a-copy-with-business-changes). Retain the applied JSON changes when merging new seed releases. Check the published template, customer link rendering and the narrower member session after each rehearsal.
