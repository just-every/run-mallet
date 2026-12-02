import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index.ts'
import type { Actor, Authority } from '../auth'
import { importPredicate } from './context'
import { cleanText, dateTime, emailAddress, issue, numericId, pageReceipt, record, string, type Issue, type Page } from './tekmetric-page'
import { reject } from './types'

type Role = 'owner' | 'admin' | 'member'
type Person = { id: string; email: string; display_name: string; role: Role; status: 'active' | 'inactive'; created_at: number }
type SavedPerson = Person & { version: number }

export async function importTekmetricPeople(db: D1Database, actor: Actor, authority: Authority, page: Page,
  roles: unknown, approval?: { fingerprint: unknown }) {
  if (!record(roles) || Object.entries(roles).some(([id, role]) => !/^[1-9]\d*$/.test(id) || typeof role !== 'string' || !['owner', 'admin', 'member'].includes(role)))
    reject('TEKMETRIC_STAFF_ROLES', 'Provide an explicit owner, admin or member mapping keyed by source employee ID.', 400)
  const grant = importPredicate(actor, authority)
  const identities = page.rows.map(({ id, payload }) => [`tm-employee-${page.shopId}-${id}`, string(payload.email).trim().toLowerCase()])
  const [gate, existing] = await db.batch([
    db.prepare(`SELECT 1 WHERE ${grant.sql}`).bind(...grant.params!),
    db.prepare(`SELECT id,email,display_name,role,status,created_at,version FROM oa_operators WHERE
      id IN (SELECT json_extract(value,'$[0]') FROM json_each(?))
      OR email IN (SELECT json_extract(value,'$[1]') FROM json_each(?))`).bind(JSON.stringify(identities), JSON.stringify(identities)),
  ])
  if (!gate.results.length) reject('FORBIDDEN', 'The current owner session cannot import staff.', 403)
  const byId = new Map((existing.results as SavedPerson[]).map(person => [person.id, person]))
  const byEmail = new Map((existing.results as SavedPerson[]).map(person => [person.email, person]))
  const emails = new Map<string, Set<number>>()
  for (const payload of page.sourceRows) {
    const email = string(payload.email).trim().toLowerCase()
    if (!numericId(payload.id) || !email) continue
    const ids = emails.get(email) ?? new Set<number>()
    ids.add(payload.id)
    emails.set(email, ids)
  }
  const rejected: Issue[] = [], notes: Issue[] = []
  const planned: { source: number; person: Person; existing?: SavedPerson }[] = []
  for (const row of page.rows) {
    const p = row.payload, role = roles[String(row.id)] as Role | undefined
    const email = string(p.email).trim().toLowerCase(), display_name = [string(p.firstName), string(p.lastName)].filter(Boolean).join(' ')
    const timestamp = dateTime(p.createdDate)
    const status = p.deletedDate == null ? 'active' : 'inactive'
    const id = `tm-employee-${page.shopId}-${row.id}`
    const existing = byId.get(id) ?? byEmail.get(email)
    let failure: string | null = null
    if (!role) failure = 'employee_role_mapping_required'
    else if (!Object.hasOwn(p, 'deletedDate') || (p.deletedDate !== null && !dateTime(p.deletedDate)))
      failure = 'employee_status_evidence_missing_or_invalid'
    else if (!emailAddress(email) || !display_name.trim() || !cleanText(display_name, 120) || (p.createdDate != null && !timestamp))
      failure = 'employee_identity_invalid_or_disallowed'
    else if ((emails.get(email)?.size ?? 0) > 1) failure = 'employee_email_duplicated'
    else if (role === 'owner' && (existing?.id !== actor.id || status !== 'active')) failure = 'source_owner_must_match_current_owner'
    else if (existing && (existing.id !== id && role !== 'owner' || existing.email !== email ||
      existing.display_name !== display_name || existing.role !== role || existing.status !== status)) failure = 'existing_employee_differs'
    if (failure) { rejected.push(issue(row, failure)); continue }
    const person: Person = { id: existing?.id ?? id, email, display_name, role: role!, status, created_at: timestamp ? Date.parse(timestamp) : 0 }
    planned.push({ source: row.id, person, existing })
    const fields = Object.keys(p).filter(key => !['id','shopId','firstName','lastName','email','createdDate','deletedDate'].includes(key) && p[key] != null && p[key] !== '')
    if (fields.length) notes.push(issue(row, 'employee_source_metadata_has_no_native_equivalent', fields.sort()))
  }
  const result = { ...pageReceipt(page, planned.length, rejected, notes), carriedIds: planned.map(entry => entry.source) }
  const fingerprint = sha256(canonicalJson({ ...result, roles }))
  if (!approval) return { ...result, fingerprint, added: 0 }
  if (approval.fingerprint !== fingerprint)
    reject('TEKMETRIC_REVIEW_CHANGED', 'The file, employee mapping or native accounts changed. Preview it again.')
  const newPeople = planned.filter(entry => !entry.existing)
  if (!newPeople.length) return { ...result, fingerprint, added: 0 }

  // The native roster is the sole authority. No invitations, sessions,
  // credential bindings or notifications are created by the import.
  const snapshot = JSON.stringify(existing.results)
  const inserts = JSON.stringify(newPeople.map(entry => entry.person))
  const time = Date.now()
  try {
    await db.batch([
      db.prepare(`INSERT INTO mallet_assert(ok) SELECT CASE WHEN (${grant.sql})
        AND NOT EXISTS(SELECT 1 FROM json_each(?) x WHERE NOT EXISTS(SELECT 1 FROM oa_operators
          WHERE id=json_extract(x.value,'$.id') AND version=json_extract(x.value,'$.version')
          AND display_name=json_extract(x.value,'$.display_name') AND email=json_extract(x.value,'$.email')
          AND role=json_extract(x.value,'$.role') AND status=json_extract(x.value,'$.status')))
        AND NOT EXISTS(SELECT 1 FROM json_each(?) x JOIN oa_operators o
          ON o.id=json_extract(x.value,'$.id') OR o.email=json_extract(x.value,'$.email'))
        THEN 1 ELSE 0 END`).bind(...grant.params!, snapshot, inserts),
      db.prepare(`INSERT INTO oa_operators(id,email,display_name,role,status,version,created_at)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.email'),json_extract(value,'$.display_name'),
          json_extract(value,'$.role'),json_extract(value,'$.status'),1,json_extract(value,'$.created_at') FROM json_each(?)`).bind(inserts),
      db.prepare(`INSERT INTO oa_auth_audit(id,actor_id,action,value,created_at)
        VALUES(?,?,'mallet:tekmetric.staff_imported',?,?)`).bind(crypto.randomUUID(), actor.id,
        JSON.stringify({ fingerprint, sourceDigest: result.sourceDigest, shopId: page.shopId,
          employees: newPeople.map(({ source, person }) => ({ source, id: person.id, role: person.role, status: person.status })) }), time),
      db.prepare('DELETE FROM mallet_assert'),
    ])
  } catch (error) {
    if (!/CHECK constraint failed.*(?:mallet_assert|ok)/i.test(String(error))) throw error
    reject('TEKMETRIC_REVIEW_CHANGED', 'The owner session or operator roster changed. Preview the file again.')
  }
  return { ...result, fingerprint, added: newPeople.length }
}
