# Fernleaf Field Services

Fernleaf is a fictional Portland landscaping and grounds-maintenance company.
Three 12-person crews cover North Portland, East Portland and the West Hills.
Four office staff handle scheduling, estimates and billing. Fernleaf uses this
example to record service for customers' irrigation controllers and other
grounds equipment.

From a separate Mallet checkout root, before the first launch, apply both
source files and start the app:

```sh
cp examples/fernleaf-field-services/branding.json src/branding.json
cp examples/fernleaf-field-services/profile.json src/mallet/profile.json
rer dev
```

Finish the owner form and enter a 0% sales tax rate for this Portland example.
Open **Customers**, choose **Equipment**, then add a customer asset such as
`Cedar Commons irrigation controller` with identifier `CC-IRR-01` and
**Service route** set to **East Portland**.

- Search **Customers** for `east portland`. Download the register CSV and
  look for the saved route in its **Service route** column.
- On the asset, enter the requested work and select **East Crew** and a crew
  lead in **Book in a visit**. Use a Portland UTC offset for the date, such
  as `2026-10-19T09:00:00-07:00`. An overlapping visit for the same crew
  is refused even when another lead is assigned.
- Prepare and approve a grounds service estimate, then open its printable
  version to see the Fernleaf heading and customer wording.

Run the repeatable journey from the checkout after dependencies and the pinned
Playwright Chromium headless shell are installed. The test loads the two
example files itself and uses isolated installations.

```sh
node --test examples/fernleaf-field-services/journey.mjs
```

For the settings, stored values and verification commands, see
[Adapting Mallet](../../docs/adapting-mallet.md).
