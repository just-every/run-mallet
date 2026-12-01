The company MCP door, supported preparation tools and current adoption limits are documented in [Company agents in Mallet](/docs/agent-door). Original preparation-key REST calls enter that same policy pipeline and require an answered policy.

Mallet has three base roles for people, preparation keys and separate scoped assistant grants. People decide; each assistant receives only its explicitly granted work.

## Roles

| Role | What they can do |
| --- | --- |
| Owner | Everything an admin can, plus download backups, restore and erase unused assets. |
| Admin | Manage jobs and quality checklists; make independent quality decisions/overrides when not the assigned technician; approve estimates, dispatch plans and invoices, export invoices, move data in and manage agent keys. |
| Member | See the jobs assigned to them, with their assets and estimates, and record parts and labor, quality check results/corrective work and technician sign-off on those jobs. |

Members cannot approve prices or export invoices.

## Invite your team

Open **People** from the workshop navigation and choose **Invite a teammate**. Choose **Member** for an assigned-job technician. The owner can also invite admins. The member picks up the invitation through their email when the installation has a configured sender. The People page shows invited and active accounts.

For local development, invite a synthetic address such as `nina@example.test`. Dev suppresses email. From the same checkout run `rer dev --as nina@example.test` and open its private opening link in a separate browser profile or context. It creates a real local session for that invitation. Keep the owner and member browser contexts separate since signing in replaces the session in a given context. Use `rer dev --as owner` to open the owner session again. Keep both links private.

If the launcher times out checking an already-running server, the installation owner can rehearse the role from the running local app. Open the original private owner launch URL in a new isolated browser context and wait for the workshop to finish opening. In that same context, open `/auth/dev/enter?as=nina%40example.test` on the saved loopback origin. Substitute the invited address, URL-encoded. This local-only route uses the browser's existing dev access and switches that context to the real member session. Use the original owner browser for booking.

Before handing over access, sign in as the member and check that their assigned job appears in **Repair orders**, an unassigned job is unavailable, and that price approval and workshop exports are refused. A recovered installation needs fresh invitations. Historic assignments retain their old operator IDs. An owner can use the takeover action on the affected repair where supported, or assign fresh bookings to the new accounts. See [recovery](https://github.com/just-every/run-mallet/blob/main/docs/operations.md#recover-the-pre-update-shop-in-a-fresh-checkout).

The same operations are available through Base's authenticated routes.

| Request | What it does |
| --- | --- |
| `GET /auth/operators` | Lists everyone and their operator IDs. |
| `POST /auth/invite` with `{"email":"sam@example.com","displayName":"Sam Patel","role":"member"}` | Invites a member (or `"admin"`). |
| `POST /auth/operator/role` with `{"operatorId":"…","role":"admin"}` | Changes a role. |
| `POST /auth/operator/status` with `{"operatorId":"…","status":"inactive"}` | Turns access off, or back on with `"active"`. |

These requests need your signed-in session and the app's exact address as their `Origin`, the same protection every Mallet form has. Invitations are emailed, so they need mail configured; while Mallet runs on your computer, mail is not sent. **Data & access** shows your own operator ID.

After the member accepts the invitation and signs in, choose them as the visit's **Technician** in **Book in a visit**. The picker shows active accounts. They then see that job and can record its work. Over the API, `technicianId` is their operator ID.

## Agent keys

An agent, such as an assistant that drafts estimates, works with a preparation key. In **Data & access**, under **Agent access**, enter an **Agent label** and press **Create preparation key**. Mallet shows the key once: copy it into the agent's private settings.

A preparation key:

- can read the workshop, including customer details, so keep it private;
- can prepare estimates, estimate revisions, dispatch plans and invoice drafts;
- cannot approve, share, record a customer's authorization, record work, export, move data in, back up, restore or erase;
- expires after 30 days, and stops working at once when you press **Revoke key** or when the person who created it loses their role.

Everything an agent prepares waits for a person. The approval record names who prepared it and who approved it, and the exact revision they approved.

[Commands and API](/docs/agent-commands) lists every command an agent can send, with examples.


## Scoped assistants

The current owner opens **Data & access → Assistant settings** to create a separate receptionist, note-polishing or reviewed-email key. Choose one service, repair or requested tentative appointment, exact start and expiry, and an explicit reason. Every grant has zero spending authority. Only a reviewed appointment email permits an outbound channel. Copy the key once into private assistant configuration.

The assistant uses its scoped tool API, identifies the AI interaction and offers a human handoff. Receptionist intake reserves existing capacity after recording the customer's request; it does not authorize repairs. Diagnostic wording is a proposal alongside the complete raw technician evidence and measurements. A person records approval or rejection without rewriting the source. The owner separately reviews the exact email recipient and content. Revocation stops queued messages, and failure or uncertainty never triggers an automatic retry.

An archive preserves these decisions and proposals but excludes assistant keys. A restored grant is historical and cannot run. These interim defaults await policy approval under ADV-008; a conversational model connection and broader channels are not included.
