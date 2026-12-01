import {assetTypes,assetType,assetTypeName,specificationFields,specificationLabels} from '../asset-types'
import {box,e,field,form,hidden,select} from './common'
import {edition} from '../profile'

const {copy, category, registerHome} = edition

export function assetFormFields(a:any={},type=assetType(a)){
 const specification=a.specifications??{}
 const options:[string,string][] = category ? [['','Not specified'], ...category.options.map((value):[string,string]=>[value,value])] : []
 if(category && a.category && !category.options.includes(a.category)) options.push([a.category,a.category])
 const specs = registerHome ? '' : specificationFields[type as keyof typeof specificationFields].map(key=>field(specificationLabels[key],'spec:'+key,'text',specification[key],'maxlength="'+(key==='components'||key==='accessories'?2000:200)+'"')).join('')
 const typeField = !registerHome && a.id && !a.assetType ? select('Asset type','assetType',assetTypes,type) : hidden('assetType',type)
 const label = !registerHome && type==='vehicle' ? 'Vehicle' : copy.recordLabel
 const identifier = registerHome ? copy.identifier : type==='vehicle' ? 'Plate or VIN' : 'Serial or identifier'
 return `<div class="fields">${field(copy.customerName,'customerName','text',a.customerName,'required maxlength="200"')}${field(copy.customerEmail,'customerEmail','email',a.customerEmail)}${field(label,'label','text',a.label,'required maxlength="200"')}${field(identifier,'identifier','text',a.identifier,'required maxlength="100"')}${category?select(category.label,'category',options,a.category):''}${specs}</div>${typeField}`
}
export function assetDetails(asset:any){
 const specs=registerHome ? [] : Object.entries(asset.specifications??{}).filter(([,value])=>value).map(([key,value])=>[specificationLabels[key]??key,value])
 if(category) specs.unshift([category.label,asset.category||'Not specified'])
 return box(copy.recordDetails,`<p>${registerHome?'':e(assetTypeName(asset))+' · '}${e(asset.identifier)}</p>${specs.length?`<dl>${specs.map(([label,value])=>`<dt>${e(label)}</dt><dd>${e(value)}</dd>`).join('')}</dl>`:''}`)
}
export function assetEdit(asset:any){
 const note = registerHome ? '' : '<p>Saved visits retain their original asset specifications. An explicitly typed asset with visits keeps its type. Legacy assets can be classified once; existing visits keep their original details.</p>'
 return box(copy.editRecord,note+form('asset.update',assetFormFields(asset),copy.saveRecord,{assetId:asset.id,version:asset.version}))
}
export function assetNativeInput(input:any){
 if(!['asset.create','asset.update'].includes(input.command))return
 const fields=Object.entries(input).filter(([key])=>key.startsWith('spec:'))
 if(!registerHome || fields.length) input.specifications=Object.fromEntries(fields.map(([key,value])=>[key.slice(5),value]))
}
export const assetTypePicker=(selected:string)=>`<form method="get" action="/app/customers#add">${select('Asset type','type',assetTypes,selected)}<button>Choose asset type</button></form>`
