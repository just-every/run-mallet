import type { CustomerScope } from './store'

export function tekmetricSources(scope: CustomerScope, includeOriginal: boolean) {
 const vins = scope.assets.map(asset => String(asset.identifier ?? '').trim().toUpperCase()).filter(vin => /^[A-HJ-NPR-Z0-9]{17}$/.test(vin))
 return {
  sql: `WITH scoped_vehicles AS (
      SELECT DISTINCT json_extract(value,'$.shopId') AS shop_id,json_extract(value,'$.vehicleId') AS vehicle_id
      FROM mallet_records WHERE kind='tekmetricOrder'
      AND (json_extract(value,'$.assetId') IN (SELECT value FROM json_each(?))
        OR json_extract(value,'$.vin') IN (SELECT value FROM json_each(?)))
    )
    SELECT s.digest,s.withdrawn_at${includeOriginal ? ',s.original' : ''}
    FROM mallet_tekmetric_sources s
    WHERE EXISTS(SELECT 1 FROM json_each(s.order_ids) source_order
      JOIN mallet_records o ON o.kind='tekmetricOrder' AND o.id=source_order.value
      JOIN scoped_vehicles v ON v.shop_id=json_extract(o.value,'$.shopId') AND v.vehicle_id=json_extract(o.value,'$.vehicleId'))
    ORDER BY s.digest`,
  params:[JSON.stringify([...scope.assetIds]),JSON.stringify(vins)],
 }
}
