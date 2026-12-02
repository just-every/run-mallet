import { canonicalJson, type D1Sql, type D1TargetAdapter, type Json, type TargetRow } from '../../modules/import-kit/src/d1/index.ts'
import { guard } from '../../modules/import-kit/src/d1/database.ts'
import { reject } from './types.ts'
import { repairshopr, tekmetric } from './sources.ts'

const sql = (sql: string, ...params: unknown[]): D1Sql => ({ sql, params })
const columns = 'r.kind,r.id,r.revision,r.value,m.import_revision,m.native_revision'
const from = 'mallet_records r LEFT JOIN mallet_import_revisions m ON m.kind=r.kind AND m.id=r.id'
const revision = "CASE WHEN m.native_revision=r.revision THEN m.import_revision ELSE 'native:'||r.revision END"
type NativeRow = { kind: string; id: string; revision: number; value: string; import_revision: string | null; native_revision: number | null }

function nativeVersion(row: TargetRow): number {
  const value = row.value as Record<string, Json>
  if (!value || value.id !== row.targetId || !Number.isSafeInteger(value.version) || (value.version as number) < 1)
    reject('IMPORT_ASSET', 'An imported record must have its native ID and numeric version.')
  canonicalJson(value)
  return value.version as number
}

function nativeTargets(destination: string, kinds: readonly string[]): D1TargetAdapter {
  const scope = (target: string, kind?: string) => {
    if (target !== destination || (kind !== undefined && !kinds.includes(kind)))
      reject('IMPORT_SCOPE', 'Unsupported import destination or record kind.')
  }
  const decode = (row: NativeRow): TargetRow => ({
    destination, targetKind: row.kind, targetId: row.id,
    revision: row.native_revision === row.revision && row.import_revision ? row.import_revision : `native:${row.revision}`,
    value: JSON.parse(row.value),
  })
  const kindParams = kinds.map(() => '?').join(',')
  return {
    async read(db, target, kind, id) {
      scope(target, kind)
      const row = await db.prepare(`SELECT ${columns} FROM ${from} WHERE r.kind=? AND r.id=?`).bind(kind,id).first<NativeRow>()
      return row ? decode(row) : undefined
    },
    matches(row, target, kind, id) {
      scope(target, kind)
      if (!row) return sql('NOT EXISTS(SELECT 1 FROM mallet_records WHERE kind=? AND id=?) AND NOT EXISTS(SELECT 1 FROM mallet_import_revisions WHERE kind=? AND id=?)', kind,id,kind,id)
      // Match exact native values and the marker, including same-version edits.
      return sql(`EXISTS(SELECT 1 FROM ${from} WHERE r.kind=? AND r.id=? AND r.revision=? AND ${revision}=? AND r.value=?)`,
        kind,id,nativeVersion(row),row.revision,JSON.stringify(row.value))
    },
    write(row) {
      const { targetKind: kind, targetId: id } = row
      scope(row.destination, kind)
      const value = row.value as Record<string, Json>, version = nativeVersion(row)
      const guards: D1Sql[] = []
      if (kind === 'asset') guards.push(guard(sql("NOT EXISTS(SELECT 1 FROM mallet_records WHERE kind='asset' AND id<>? AND lower(json_extract(value,'$.identifier'))=lower(?))", id,value.identifier)))
      if (kind === 'asset' && typeof value.customerAccountId === 'string') guards.push(guard(sql(`EXISTS(
        SELECT 1 FROM mallet_records a JOIN mallet_records c ON c.kind='contact' AND c.id=json_extract(a.value,'$.billingContactId')
        WHERE a.kind='customerAccount' AND a.id=? AND json_extract(a.value,'$.mergedInto') IS NULL
          AND json_extract(a.value,'$.privacyErasedAt') IS NULL AND json_extract(c.value,'$.privacyErasedAt') IS NULL
          AND json_extract(a.value,'$.name')=? AND json_extract(c.value,'$.email')=?)`, value.customerAccountId,value.customerName,value.customerEmail)))
      if (kind === 'customerAccount') guards.push(guard(sql("EXISTS(SELECT 1 FROM mallet_records WHERE kind='contact' AND id=?)", value.billingContactId)))
      return [
        ...guards,
        sql('INSERT INTO mallet_records(kind,id,revision,value) VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET revision=excluded.revision,value=excluded.value', kind,id,version,JSON.stringify(value)),
        sql('INSERT INTO mallet_import_revisions(kind,id,import_revision,native_revision) VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET import_revision=excluded.import_revision,native_revision=excluded.native_revision', kind,id,row.revision,version),
      ]
    },
    remove(target, kind, id) {
      scope(target, kind)
      // Guard retained relationship IDs, including ones in frozen snapshots.
      // Reversal removes each account before its corresponding contact.
      const references = kind === 'asset' ? [] : [guard(sql(`NOT EXISTS(
        SELECT 1 FROM mallet_records r,json_tree(r.value) ref
        WHERE r.id<>? AND r.kind NOT IN ('audit','event') AND instr(r.value,?)>0 AND ref.atom=?
      ) AND NOT EXISTS(SELECT 1 FROM mallet_portal_tokens WHERE account_id=? OR contact_id=?)`,id,id,id,id,id))]
      return [...references, sql('DELETE FROM mallet_import_revisions WHERE kind=? AND id=?',kind,id), sql('DELETE FROM mallet_records WHERE kind=? AND id=?',kind,id)]
    },
    async list(db, target) {
      scope(target)
      const rows = await db.prepare(`SELECT ${columns} FROM ${from} WHERE r.kind IN (${kindParams}) ORDER BY r.kind,r.id`).bind(...kinds).all<NativeRow>()
      return rows.results.map(decode)
    },
    matchesCount(count, target) {
      scope(target)
      return sql(`(SELECT COUNT(*) FROM mallet_records WHERE kind IN (${kindParams}))=?`, ...kinds,count)
    },
  }
}

export const assetTargets = nativeTargets(repairshopr.destination, ['asset'])
export const customerTargets = nativeTargets(tekmetric.destination, ['contact','customerAccount'])
