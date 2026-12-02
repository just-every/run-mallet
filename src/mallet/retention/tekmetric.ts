import type { CustomerScope } from './store'

// The original still has any whitespace stripped by the importer's String.trim().
const vinWhitespace='char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)'

export function tekmetricSources(scope: CustomerScope, includeOriginal: boolean) {
 const sourceCustomers = scope.accounts.flatMap(account => account.tekmetricShopId && account.tekmetricCustomerId
   ? [[account.tekmetricShopId, account.tekmetricCustomerId]] : [])
 const sourceVehicles = scope.assets.flatMap(asset => {
  const id = /^tm-vehicle-(\d+)-(\d+)$/.exec(asset.id)
  return id ? [[Number(id[1]), Number(id[2])]] : []
 })
 const vins = scope.assets.map(asset => String(asset.identifier ?? '').trim().toUpperCase()).filter(vin => /^[A-HJ-NPR-Z0-9]{17}$/.test(vin))
 return {
  sql: `WITH asset_vins AS (SELECT value AS vin FROM json_each(?)), scoped_vehicles AS (
      SELECT DISTINCT json_extract(value,'$.shopId') AS shop_id,json_extract(value,'$.vehicleId') AS vehicle_id,
        json_extract(value,'$.vin') AS vin
      FROM mallet_records WHERE kind='tekmetricOrder'
      AND (json_extract(value,'$.assetId') IN (SELECT value FROM json_each(?))
        OR json_extract(value,'$.vin') IN (SELECT vin FROM asset_vins))
    )
    SELECT s.digest,s.withdrawn_at${includeOriginal ? ',s.original' : ''}
    FROM mallet_tekmetric_sources s
    WHERE EXISTS(SELECT 1 FROM json_each(s.order_ids) source_order
      JOIN mallet_records o ON o.kind='tekmetricOrder' AND o.id=source_order.value
      JOIN scoped_vehicles v ON v.shop_id=json_extract(o.value,'$.shopId') AND v.vehicle_id=json_extract(o.value,'$.vehicleId'))
    OR EXISTS(SELECT 1 FROM json_each(ltrim(s.original,char(65279)),'$.vehicles') source_vehicle
      WHERE CASE WHEN source_vehicle.type='object' THEN upper(trim(json_extract(source_vehicle.value,'$.vin'),${vinWhitespace})) END
        IN (SELECT vin FROM asset_vins UNION SELECT vin FROM scoped_vehicles))
    OR EXISTS(SELECT 1 FROM json_each(ltrim(s.original,char(65279)),'$.content') o
      WHERE o.type='object' AND
       (json_array(json_extract(o.value,'$.shopId'),json_extract(o.value,'$.customerId')) IN (SELECT value FROM json_each(?))
        OR json_array(json_extract(o.value,'$.shopId'),json_extract(o.value,'$.vehicleId')) IN (SELECT value FROM json_each(?))))
    ORDER BY s.digest`,
  params:[JSON.stringify(vins),JSON.stringify([...scope.assetIds]),JSON.stringify(sourceCustomers),JSON.stringify(sourceVehicles)],
 }
}
