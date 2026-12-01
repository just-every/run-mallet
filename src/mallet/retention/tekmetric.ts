import type { CustomerScope } from './store'

export function tekmetricSources(scope: CustomerScope, includeOriginal: boolean) {
 const vins = scope.assets.map(asset => String(asset.identifier ?? '').trim().toUpperCase()).filter(vin => /^[A-HJ-NPR-Z0-9]{17}$/.test(vin))
 return {
  sql: `SELECT s.digest,s.withdrawn_at${includeOriginal ? ',s.original' : ''}
    FROM mallet_tekmetric_sources s
    WHERE EXISTS(SELECT 1 FROM json_each(s.order_ids) source_order
      JOIN mallet_records o ON o.kind='tekmetricOrder' AND o.id=source_order.value
      WHERE json_extract(o.value,'$.assetId') IN (SELECT value FROM json_each(?))
         OR json_extract(o.value,'$.vin') IN (SELECT value FROM json_each(?)))
    ORDER BY s.digest`,
  params:[JSON.stringify([...scope.assetIds]),JSON.stringify(vins)],
 }
}
