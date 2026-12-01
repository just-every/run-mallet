import {assetTypes,assetType,assetTypeName,specificationFields,specificationLabels} from '../asset-types'
import type {VinReview} from '../check-in'
import {box,e,field,form,hidden,select,when} from './common'
export function assetFormFields(a:any={},type=assetType(a),registration=false){
 const specification=a.specifications??{}
 const legacy=a.id&&!a.assetType
 const fields=legacy?[]:specificationFields[type as keyof typeof specificationFields]
 const identifierLabel=a.vinDecode?'VIN':type==='vehicle'?'Plate or VIN':'Serial or identifier'
 return `<div class="fields">${field('Customer name','customerName','text',a.customerName,'required maxlength="200"')}${field('Customer email','customerEmail','email',a.customerEmail)}${field(registration?'Vehicle name (optional with year, make or model)':type==='vehicle'?'Vehicle':'Asset label','label','text',a.label,registration?'maxlength="200"':'required maxlength="200"')}${registration?'':field(identifierLabel,'identifier','text',a.identifier,`required maxlength="100"${a.vinDecode?' readonly':''}`)}${fields.map(key=>field(specificationLabels[key],'spec:'+key,'text',specification[key],'maxlength="'+(key==='components'||key==='accessories'?2000:200)+'"')).join('')}</div>${legacy?select('Asset type','assetType',assetTypes,type):hidden('assetType',type)}`
}
export function vehicleRegistrationPage(a:any,requestId:string,review?:VinReview){
 const back=requestId?'/app/check-ins':'/app/customers#add'
 const lookup=review?.proof
  ?field('VIN','identifier','text',a.identifier,'required readonly')+hidden('vinReview',review.proof)+vinSource(review.decode)
  :field('VIN or plate','identifier','text',a.identifier,`required maxlength="100"${requestId?' readonly':''}`)+'<p>Look up a 17-character VIN with NHTSA vPIC, or enter the vehicle details manually. The lookup sends only the VIN.</p>'
 const lookupButton=review?.proof?'':' <button name="lookupVin" value="yes" formnovalidate>Look up VIN</button>'
 const registration=`<form method="post" action="/app/actions">${hidden('command','checkin.registerVehicle')}${hidden('requestId',requestId)}${lookup}${assetFormFields(a,'vehicle',true)}<button>Save vehicle</button>${lookupButton}</form>`
 return `<div class="narrow"><p><a href="${back}">${requestId?'Return to check-in queue':'Return to customers'}</a></p>${box('Vehicle details',`${review?.message?`<p role="status">${e(review.message)}</p>`:''}${registration}`)}</div>`
}
function vinSource(source:VinReview['decode']){
 return source?`<details><summary>${e(source.provider)} response</summary><p>VIN ${e(source.vin)} looked up ${when(source.at)}.</p><pre>${e(JSON.stringify(source.response,null,2))}</pre></details>`:''
}
export function assetDetails(asset:any){
 const specs=Object.entries(asset.specifications??{}).filter(([,value])=>value)
 return box('Asset details',`<p>${e(assetTypeName(asset))} · ${e(asset.identifier)}</p>${specs.length?`<dl>${specs.map(([key,value])=>`<dt>${e(specificationLabels[key]??key)}</dt><dd>${e(value)}</dd>`).join('')}</dl>`:''}${vinSource(asset.vinDecode)}`)
}
export function assetEdit(asset:any){return box('Edit asset details',`<p>Saved visits retain their original asset specifications. An explicitly typed asset with visits keeps its type. Legacy assets can be classified once; existing visits keep their original details.</p>${form('asset.update',assetFormFields(asset),'Save asset details',{assetId:asset.id,version:asset.version})}`)}
export function assetNativeInput(input:any){
 if(!['asset.create','asset.update','checkin.registerVehicle'].includes(input.command))return
 const fields=Object.entries(input).filter(([key])=>key.startsWith('spec:'))
 input.specifications=Object.fromEntries(fields.map(([key,value])=>[key.slice(5),value]))
}
export const assetTypePicker=(selected:string)=>`<form method="get" action="/app/customers#add">${select('Asset type','type',assetTypes,selected)}<button>Choose asset type</button></form>`
