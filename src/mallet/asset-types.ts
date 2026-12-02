import {choice,fail,object,rows,text,type Row,type State} from './model'
import {edition,profile} from './profile'
export const assetTypes=[['vehicle','Vehicle'],['bicycle','Bicycle'],['equipment','Equipment'],['device','Device']] as [string,string][]
export const assetType=(asset:any):string=>asset.assetType??'vehicle'
export const assetTypeName=(asset:any)=>!asset.assetType?'Legacy asset':assetTypes.find(([id])=>id===assetType(asset))?.[1]??'Vehicle'
export const specificationFields={vehicle:['year','make','model','engine','trim','drivetrain','fuel'],bicycle:['frame','components'],equipment:['model'],device:['model','imei','accessories']} as const
export const specificationLabels:Record<string,string>={year:'Model year',make:'Make',model:'Model',engine:'Engine',trim:'Trim',drivetrain:'Drivetrain',fuel:'Fuel',frame:'Frame specification',components:'Component specifications',imei:'IMEI (if present)',accessories:'Expected accessories'}
export function normalizedVin(value:unknown){
 const vin=typeof value==='string'?value.trim():''
 return /^[A-HJ-NPR-Z0-9]{17}$/i.test(vin)?vin.toUpperCase():null
}
export const assetByIdentifier=(s:State,identifier:string,exceptId?:string)=>rows(s,'asset').find(a=>a.id!==exceptId&&a.identifier.trim().toLowerCase()===identifier.toLowerCase())
export function typedAssetFields(p:any,previous?:Row){
 const type=choice(p.assetType??previous?.assetType??'vehicle',['vehicle','bicycle','equipment','device'],'asset type')
 if(previous?.assetType&&previous.visits?.length&&type!==assetType(previous))fail('ASSET_TYPE','An asset with visits keeps its type; create a separate asset for a different item.')
 const input=object(p.specifications??previous?.specifications??{},'specifications'),allowed:readonly string[]=specificationFields[type]
 if(Object.keys(input).some(key=>!allowed.includes(key)))fail('INPUT','Use only specifications for the selected asset type.',null,400)
 const specifications=Object.fromEntries(allowed.map(key=>[key,text(input[key],specificationLabels[key],key==='components'||key==='accessories'?2000:200,true)]).filter(([,value])=>type!=='vehicle'||value))
 if(edition.category||!profile.equipmentCategory&&p.category===undefined)
  return {assetType:type,specifications,...(previous?.category===undefined?{}:{category:previous.category})}
 const category = type==='equipment' ? previous?.category : undefined
 if(p.category===undefined) return {assetType:type,specifications,...(previous?.category!==undefined?{category}:{})}
 const setting=profile.equipmentCategory
 if(type!=='equipment'||!setting)fail('INPUT','A category is only available for equipment when configured.',null,400)
 const selected=text(p.category,setting.label,100,true)
 if(selected&&selected!==category&&!setting.choices.includes(selected))fail('INPUT',`Choose a listed value for ${setting.label}.`,null,400)
 return {assetType:type,specifications,category:selected}
}
export function assetSnapshot(asset:any){
 return {customerName:asset.customerName,customerEmail:asset.customerEmail,label:asset.label,identifier:asset.identifier,...(asset.customerOwnershipVersion?{customerOwnershipVersion:asset.customerOwnershipVersion}:{}),...(asset.category===undefined?{}:{category:asset.category}),...(asset.assetType?{assetType:asset.assetType,specifications:structuredClone(asset.specifications??{})}:{})}
}
// Vehicles retain the existing mileage-out gate. Equipment uses observed hours;
// bicycle and device returns have no invented odometer reading.
export const requiresReturnReading=(asset:any)=>['vehicle','equipment'].includes(assetType(asset))
