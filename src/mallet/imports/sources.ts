export const repairshopr = {
  name: 'RepairShopr customer and asset snapshots',
  destination: 'mallet:asset-register',
  namespace: 'repairshopr:customer-asset-snapshots',
  mappingVersion: 'repairshopr-customer-assets-v1',
} as const

export const tekmetric = {
  source: 'tekmetric',
  name: 'Tekmetric customer list',
  destination: 'mallet:customer-register',
  namespace: 'tekmetric:customers-csv',
  mappingVersion: 'tekmetric-customers-v1',
} as const


export const tekmetricCustomers = {
  name: 'Tekmetric API customers',
  destination: tekmetric.destination,
  namespace: 'tekmetric:api-customers',
  mappingVersion: 'tekmetric-api-customers-v2',
} as const

export const tekmetricVehicles = {
  name: 'Tekmetric API vehicles',
  destination: repairshopr.destination,
  namespace: 'tekmetric:api-vehicles',
  mappingVersion: 'tekmetric-api-vehicles-v1',
} as const
