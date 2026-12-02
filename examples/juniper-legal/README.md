# Juniper Legal

Juniper Legal is a fictional 25-lawyer employment-law firm in Toronto.
Intake managers register prospective clients and classify inquiries so the
firm can route them to a lawyer. Initial consultations usually take 45
minutes. The firm uses its existing process to clear conflicts before
scheduling.

## Run the example

From the root of a fresh Mallet checkout, copy the two settings files into
their runtime locations and start the app. If you already have a server in
this checkout, stop it first with `rer dev --stop`.

```sh
cp examples/juniper-legal/branding.json src/branding.json
cp examples/juniper-legal/profile.json src/mallet/profile.json
rer dev
```

The public Lobby explains the workspace in Juniper's name. Open the
private owner sign-in link locally and complete setup if prompted.

1. In **Matter register**, choose **Open matter**. Enter a fictional
   client name and email, a title such as **Dismissal intake**, an unused
   reference such as **JL-001** and **Wrongful dismissal** as the **Practice
   area**.
2. Open **Matter register** and search for **wrongful dismissal**. Open the
   matching matter and select **Download matter history CSV** to see its
   **Practice area** column.
3. In **Schedule a consultation**, choose an assigned user and a room or
   video resource. Enter a start time such as `2026-12-15T09:00:00-05:00`.
   Leave the end blank to finish at 9:45 a.m. Toronto time. The form accepts
   an explicit end when you need a different duration. The consultation page
   shows the practice area at booking and displays times in your browser's
   timezone.

This example covers intake classification and consultation scheduling.
It relies on the firm's existing conflict clearance, document storage and
billing processes. Use fictional records for the walkthrough.

The generic defaults are committed in `src/branding.json` and
`src/mallet/profile.json`. To switch this checkout back, stop the server
and restore those files from the seed commit. Local records remain in the
checkout's data store, so use a separate checkout if you want separate
workspaces.
