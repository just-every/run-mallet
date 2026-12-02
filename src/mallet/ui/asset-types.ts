import {assetTypes,assetType,assetTypeName,specificationFields,specificationLabels} from '../asset-types'
import type {VinReview} from '../check-in'
import {box,e,field,form,hidden,select,when} from './common'
import {edition,profile} from '../profile'

const {copy, category, registerHome} = edition

function categoryField(a:any,type:string) {
 const setting=profile.equipmentCategory
 if(!setting||type!=='equipment')return ''
 const options:[string,string][]=[['','Choose a category'],...setting.choices.map(value=>[value,value] as [string,string])]
 if(a.category&&!setting.choices.includes(a.category))options.push([a.category,a.category])
 return select(setting.label,'category',options,a.category)
}

export function assetFormFields(a:any={},type=assetType(a),registration=false){
 const specification=a.specifications??{}
 const options:[string,string][] = category ? [['','Not specified'], ...category.options.map((value):[string,string]=>[value,value])] : []
 if(category && a.category && !category.options.includes(a.category)) options.push([a.category,a.category])
 const specs = registerHome || (a.id && !a.assetType) ? '' : specificationFields[type as keyof typeof specificationFields].map(key=>field(specificationLabels[key],'spec:'+key,'text',specification[key],'maxlength="'+(key==='components'||key==='accessories'?2000:200)+'"')).join('')
 const typeField = !registerHome && a.id && !a.assetType ? select('Asset type','assetType',assetTypes,type) : hidden('assetType',type)
 const label = !registerHome && type==='vehicle' ? 'Vehicle' : copy.recordLabel
 const identifier = a.vinDecode?'VIN':registerHome ? copy.identifier : type==='vehicle' ? 'Plate or VIN' : 'Serial or identifier'
 return `<div class="fields">${field(copy.customerName,'customerName','text',a.customerName,'required maxlength="200"')}${field(copy.customerEmail,'customerEmail','email',a.customerEmail)}${field(registration?'Vehicle name (optional with year, make or model)':label,'label','text',a.label,registration?'maxlength="200"':'required maxlength="200"')}${registration?'':field(identifier,'identifier','text',a.identifier,`required maxlength="100"${a.vinDecode?' readonly':''}`)}${category?select(category.label,'category',options,a.category):categoryField(a,type)}${specs}</div>${typeField}`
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
 const specs=registerHome ? [] : Object.entries(asset.specifications??{}).filter(([,value])=>value).map(([key,value])=>[specificationLabels[key]??key,value])
 if(category) specs.unshift([category.label,asset.category||'Not specified'])
 else if(profile.equipmentCategory&&asset.category) specs.push([profile.equipmentCategory.label,asset.category])
 return box(copy.recordDetails,`<p>${registerHome?'':e(assetTypeName(asset))+' · '}${e(asset.identifier)}</p>${specs.length?`<dl>${specs.map(([label,value])=>`<dt>${e(label)}</dt><dd>${e(value)}</dd>`).join('')}</dl>`:''}${vinSource(asset.vinDecode)}`)
}
export function assetEdit(asset:any){
 const note = registerHome ? '' : '<p>Saved visits retain their original asset specifications. An explicitly typed asset with visits keeps its type. Legacy assets can be classified once; existing visits keep their original details.</p>'
 return box(copy.editRecord,note+form('asset.update',assetFormFields(asset),copy.saveRecord,{assetId:asset.id,version:asset.version}))
}
export function assetNativeInput(input:any){
 if(!['asset.create','asset.update','checkin.registerVehicle'].includes(input.command))return
 const fields=Object.entries(input).filter(([key])=>key.startsWith('spec:'))
 if(!registerHome || fields.length) input.specifications=Object.fromEntries(fields.map(([key,value])=>[key.slice(5),value]))
}
export const assetTypePicker=(selected:string)=>`<form method="get" action="/app/customers#add">${select('Asset type','type',assetTypes,selected)}<button>Choose asset type</button></form>`
