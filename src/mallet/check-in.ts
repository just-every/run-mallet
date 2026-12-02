import {createHash} from 'node:crypto'
import {boundedJson} from '@runeditrun/rer/modules/portability/http'
import type {Bindings} from '../auth.server'
import type {Authority} from './auth'
import {assetByIdentifier,assetType,normalizedVin} from './asset-types'
import {bump,choice,event,expectVersion,fail,find,integer,load,object,put,text,who,type Context,type Handler,type Row} from './model'
import {current,estimates} from './estimates'
import {lines,totals} from './money'
import {configuredTax} from './tax'
import {workshop} from './workshop'
import {intakeDisclosures} from './intake-form-copy'
import {open,seal} from './strong-auth/secret-box'

export const checkInCommands=['checkin.issue','checkin.submit','checkin.confirm','checkin.revoke','checkin.registerVehicle'] as const
export const internalCheckInCommands=['checkin.submit','checkin.registerVehicle']
export const CHECKIN_DIAGNOSTIC_CONSENT='I authorize only the exact diagnostic assessment and total shown here, subject to the advisor confirming this booking and diagnostic spend. Requested repairs, teardown and payment charges require separate authorization.'
export const CHECKIN_ELECTRONIC_CONSENT='I agree to sign this check-in electronically and receive its printable queue receipt through this private link. This consent covers this check-in only.'
const hash=(value:any)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

const vinReviewPurpose='check-in-vpic-review'
const maxDecodeBytes=32*1024
const vpicText=(value:unknown,max=200)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]+/g,' ').trim().slice(0,max):''
type VinDecode={provider:'NHTSA vPIC';vin:string;at:string;response:unknown}
export type VinReview={message:string;decode?:VinDecode;specifications?:Record<string,string>;proof?:string}

export async function reviewVin(env:Bindings,authority:Authority,operatorId:string,identifier:unknown,requestId:string):Promise<VinReview>{
 const vin=normalizedVin(identifier)
 if(!vin)return {message:'Enter a 17-character VIN without I, O or Q. You can also enter vehicle details manually.'}
 if(!await env.DB.prepare(`SELECT 1 AS ok WHERE (${authority.sql})`).bind(...authority.params).first())fail('FORBIDDEN','A current advisor session is required.',null,403)
 const state=await load(env.DB)
 if(requestId)requireCheckInIdentifier(find(state,'counterIntake',requestId),vin)
 const existing=assetByIdentifier(state,vin)
 if(existing){
  if(assetType(existing)==='vehicle')fail('DUPLICATE_VIN','This VIN is already on file.',{assetId:existing.id})
  fail('DUPLICATE','An asset with that identifier is already on file.')
 }

 const unavailable={message:'NHTSA vPIC could not decode this VIN. Enter the vehicle details manually or try the lookup again.'}
 let response:any
 try{
  const result=await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin}?format=json`,{redirect:'manual',signal:AbortSignal.timeout(5000)})
  if(!result.ok)return unavailable
  response=await boundedJson(result,maxDecodeBytes)
 }catch{return unavailable}
 const decoded=Array.isArray(response?.Results)&&response.Results.length===1?response.Results[0]:null
 if(!decoded||normalizedVin(decoded.VIN)!==vin)return unavailable

 const value=(key:string)=>vpicText(decoded[key])
 const liters=value('DisplacementL'),cylinders=value('EngineCylinders')
 const engine=[liters&&`${liters} L`,cylinders&&`${cylinders} cylinders`,value('EngineConfiguration'),value('EngineModel')].filter(Boolean).join(' · ').slice(0,200)
 const specifications=Object.fromEntries(Object.entries({year:value('ModelYear'),make:value('Make'),model:value('Model'),engine,trim:value('Trim'),drivetrain:value('DriveType'),fuel:value('FuelTypePrimary')}).filter(([,field])=>field))
 if(!Object.keys(specifications).length)return unavailable
 const decode:VinDecode={provider:'NHTSA vPIC',vin,at:new Date().toISOString(),response}
 const warning=value('ErrorCode')!=='0'&&vpicText(decoded.ErrorText,1000)
 return {decode,specifications,proof:await seal(env,vinReviewPurpose,operatorId,new TextEncoder().encode(JSON.stringify(decode))),message:warning?`NHTSA vPIC reported: ${warning} Verify the details before saving.`:'Review the NHTSA vPIC details and correct or complete them before saving.'}
}

export async function reviewedVinDecode(env:Bindings,operatorId:string,identifier:unknown,proof:unknown):Promise<VinDecode|undefined>{
 if(!proof)return
 try{
  if(typeof proof!=='string'||proof.length>maxDecodeBytes*2)throw Error('Invalid review')
  const decoded:VinDecode=JSON.parse(new TextDecoder().decode(await open(env,vinReviewPurpose,operatorId,proof)))
  if(decoded.vin===normalizedVin(identifier))return decoded
 }catch{/* A stale or invalid review can be repeated. */}
 fail('VIN_REVIEW','Look up this VIN again before saving its decoded details.',null,400)
}

export function checkInVehicle(checkIn:Row){
 if(checkIn.revoked||checkIn.status!=='queued'||!checkIn.submission)fail('CHECKIN_STATE','Choose a submitted check-in from the queue.')
 const {contactName:customerName,email:customerEmail,vehicleIdentifier:identifier}=checkIn.submission
 return {customerName,customerEmail,identifier}
}
function requireCheckInIdentifier(checkIn:Row,identifier:string){
 if(checkInVehicle(checkIn).identifier.toLowerCase()!==identifier.toLowerCase())fail('CHECKIN_VEHICLE','Use the identifier submitted for this check-in.')
}

function taxSnapshot(c:Context){
 const {currency,ratePercent,rateMillionths,partsTaxable,laborTaxable}=configuredTax(c.s)
 return {currency,ratePercent,rateMillionths,partsTaxable,laborTaxable}
}
function diagnosticLine(row:Row){
 const line=row.quote.lines[0]
 return {id:line.id,kind:'labor',description:line.description,quantity:1,unitCents:line.unitCents}
}
function submission(row:Row,p:any){
 const email=text(p.email,'customer email',254)
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail('INPUT','Provide a valid customer email.',null,400)
 const requestedWork=text(p.requestedWork,'requested work',4000),rawAnswers=p.answers===undefined?{}:object(p.answers,'custom answers')
 const answers={symptom:requestedWork,...Object.fromEntries((row.template.fields??[]).map((f:any)=>[f.key,text(rawAnswers[f.key],f.label,2000,true)]))}
 const missingFields=(row.template.fields??[]).filter((f:any)=>f.required&&!answers[f.key as keyof typeof answers]).map((f:any)=>f.key)
 if(missingFields.length)fail('CHECKIN_FIELDS','Complete each required check-in field.',{missing:missingFields},422)
 const acknowledgments=Object.fromEntries((row.template.acknowledgments??[]).map((a:any)=>[a.key,p.acknowledgments?.[a.key]===true]))
 const missing=(row.template.acknowledgments??[]).filter((a:any)=>!acknowledgments[a.key]).map((a:any)=>a.key)
 if(missing.length)fail('CHECKIN_ACKNOWLEDGMENTS','Acknowledge each separately listed term before submitting.',{missing},422)
 if(p.diagnosticConsent!==true||p.electronicConsent!==true)fail('CHECKIN_CONSENT','Consent to the exact diagnostic total and electronic signing and receipt before submitting.',null,422)
 const diagnosticTotalCents=integer(p.diagnosticTotalCents,'diagnostic total in USD cents')
 if(diagnosticTotalCents!==row.quote.totals.totalCents)fail('CHECKIN_PRICE','Consent must name the exact issued diagnostic total.')
 return {contactName:text(p.contactName,'contact name'),email,phone:text(p.phone,'contact phone',100),vehicleIdentifier:text(p.vehicleIdentifier,'vehicle identifier',100),requestedWork,channel:choice(p.channel,['walk-in','drop-box','mobile'],'check-in channel'),keyDrop:text(p.keyDrop,'non-secret key drop notes',1000,true),typedName:text(p.typedName,'typed signature'),diagnosticConsent:true,electronicConsent:true,diagnosticTotalCents,answers,acknowledgments}
}
/** Apply native booking and estimate handlers in a single staged transaction. */
function confirm(c:Context,row:Row,p:any){
 expectVersion(row,p.version)
 if(row.revoked)fail('CHECKIN_REVOKED','A revoked check-in cannot be confirmed.')
 if(row.status!=='queued'||!row.receipt)fail('CHECKIN_STATE','Review a submitted check-in before confirming it.')
 if(p.confirmBooking!==true||p.confirmDiagnosticSpend!==true)fail('CHECKIN_CONFIRM','Explicitly confirm both booking and diagnostic spend.')
 if(integer(p.reviewedDiagnosticTotalCents,'reviewed diagnostic total')!==row.quote.totals.totalCents)fail('CHECKIN_PRICE','Review the exact customer-consented diagnostic total.')
 const asset=find(c.s,'asset',p.assetId);expectVersion(asset,p.assetVersion)
 if(asset.identifier.trim().toLowerCase()!==row.submission.vehicleIdentifier.toLowerCase())fail('CHECKIN_VEHICLE','Match the submitted vehicle identifier to the existing vehicle before confirming.')
 const review={assetId:asset.id,assetVersion:asset.version,contactEvidence:text(p.contactEvidence,'contact verification evidence',2000),vehicleEvidence:text(p.vehicleEvidence,'vehicle verification evidence',2000),keyReceipt:text(p.keyReceipt,'physical key receipt',2000),confirmBooking:true,confirmDiagnosticSpend:true,reviewedDiagnosticTotalCents:p.reviewedDiagnosticTotalCents}
 const tax=taxSnapshot(c),repriced=lines([diagnosticLine(row)],tax)
 if(JSON.stringify(tax)!==JSON.stringify(row.quote.tax)||JSON.stringify(totals(repriced))!==JSON.stringify(row.quote.totals))fail('CHECKIN_PRICE_CHANGED','The shop tax or diagnostic total changed. Issue a new invitation and obtain new customer consent.')
 const staged:Context={...c,s:structuredClone(c.s)}
 const booked=workshop(staged,'job.book',{assetId:asset.id,version:asset.version,title:'Diagnostic assessment',notes:'Check-in '+row.id+'. Requested work is retained in the queue receipt and remains unapproved.',...Object.fromEntries(['bayId','technicianId','startAt','endAt'].map(key=>[key,p[key]]))})
 let estimate=estimates(staged,'estimate.prepare',{jobId:booked.id,version:booked.version,lines:[diagnosticLine(row)],notes:'Diagnostic assessment only. No repair or teardown scope. Signed check-in record '+row.id})
 if(JSON.stringify(current(estimate).lines)!==JSON.stringify(row.quote.lines)||JSON.stringify(current(estimate).totals)!==JSON.stringify(row.quote.totals))fail('CHECKIN_PRICE_CHANGED','The diagnostic estimate no longer matches the signed quote. Obtain new consent.')
 estimate=estimates(staged,'estimate.approve',{estimateId:estimate.id,version:estimate.version,revision:1})
 estimate=estimates(staged,'estimate.markSent',{estimateId:estimate.id,version:estimate.version,revision:1,method:'manual share',note:'Exact diagnostic quote was shown on signed check-in '+row.id+'. No outbound message was sent.'})
 estimate=estimates(staged,'estimate.authorise',{estimateId:estimate.id,version:estimate.version,revision:1,lineIds:[row.quote.lines[0].id],customerName:row.submission.typedName,method:'signed',evidence:'Customer diagnostic-only consent on check-in '+row.id+' at '+row.receipt.signature.at+'; its immutable signed receipt and checksum are linked in that check-in record. Advisor verified contact and vehicle and explicitly confirmed the booking and exact diagnostic spend.'})
 const record={requestId:row.id,jobId:booked.id,estimateId:estimate.id,estimateRevision:1,diagnosticLineId:row.quote.lines[0].id,customerReceiptSha256:row.receipt.sha256,...review,review,quote:structuredClone(row.quote),by:who(c),at:c.now}
 const saved=bump(staged.s,'counterIntake',find(staged.s,'counterIntake',row.id),{status:'confirmed',jobId:booked.id,confirmation:{...record,sha256:hash(record)}})
 event(staged,'checkin.confirm',booked.id,row.id,{receiptSha256:row.receipt.sha256,confirmationSha256:saved.confirmation.sha256,estimateId:estimate.id})
 c.s.records=staged.s.records
 return saved
}
export const checkIns:Handler=(c,command,p)=>{
 if(!(checkInCommands as readonly string[]).includes(command))return
 if(command!=='checkin.submit'&&!['owner','admin'].includes(c.actor.role))fail('FORBIDDEN','Only the owner or service advisor may manage check-ins.',null,403)
 if(command==='checkin.registerVehicle'){
  const identifier=normalizedVin(p.identifier)??text(p.identifier,'VIN or plate',100)
  if(p.requestId)requireCheckInIdentifier(find(c.s,'counterIntake',p.requestId),identifier)
  const label=p.label?.trim()||[p.specifications?.year,p.specifications?.make,p.specifications?.model].map(value=>vpicText(value)).filter(Boolean).join(' ').slice(0,200)
  const asset=workshop(c,'asset.create',{...p,identifier,label,assetType:'vehicle'})
  if(p.vinDecode)asset.vinDecode=p.vinDecode
  return asset
 }
 if(command==='checkin.issue'){
  const template=find(c.s,'intakeTemplate',p.templateId);expectVersion(template,p.templateVersion)
  const snapshot=structuredClone(template.revisions.at(-1)),tax=taxSnapshot(c)
  const priced=lines([{kind:'labor',description:'Diagnostic assessment only; no repair or teardown',quantity:1,unitCents:snapshot.diagnosticFeeCents}],tax)
  const disclosures={...intakeDisclosures(''),requirements:'You need an internet-connected phone, tablet or computer and a current web browser that displays HTML. Save this web page or print it (including print to PDF) to retain your receipt; a printer is needed for a paper copy. No email or attachment is sent automatically.',scope:'Electronic consent applies to this check-in and its queue receipt only. Diagnostic assessment requires advisor confirmation. Repairs, teardown and payments need separate authorization.',email:'Check your contact email before submitting. To change it after submitting, contact the shop; the shop must revoke this invitation and issue a replacement. The printable receipt is available immediately through this private link; no email is sent automatically.',access:'You can save or print your signed queue receipt through this private link. Link possession and a typed name do not verify identity; the advisor verifies contact and vehicle before confirming.'}
  const row=put(c.s,'counterIntake',{templateId:template.id,templateVersion:template.version,template:snapshot,quote:{lines:priced,totals:totals(priced),tax},electronicDisclosures:disclosures,status:'invited',submission:null,receipt:null,confirmation:null,jobId:null,expiresAt:new Date(Date.parse(c.now)+7*86400000).toISOString(),revoked:null,by:who(c),at:c.now})
  event(c,command,null,row.id,{templateId:template.id,templateRevision:snapshot.n});return row
 }
 const row=find(c.s,'counterIntake',p.requestId)
 if(command==='checkin.revoke'){
  expectVersion(row,p.version)
  if(row.revoked)fail('CHECKIN_REVOKED','This invitation is already revoked.')
  const saved=bump(c.s,'counterIntake',row,{revoked:{reason:text(p.reason,'revocation reason',2000),by:who(c),at:c.now}})
  event(c,command,row.jobId,row.id,{});return saved
 }
 if(command==='checkin.confirm')return confirm(c,row,p)
 if(c.actor.role!=='customer'||c.actor.id!=='check-in:'+row.id)fail('FORBIDDEN','Use this check-in’s own private customer invitation.',null,403)
 if(row.revoked||row.expiresAt<=c.now)fail('NOT_FOUND','This check-in invitation is unavailable.',null,404)
 object(p,'check-in submission')
 const entered=submission(row,p)
 if(row.submission){
  if(JSON.stringify(entered)!==JSON.stringify(row.submission))fail('CHECKIN_REPLAY','This check-in was already submitted. Contact the shop to correct it.')
  return row
 }
 const {by:_staff,...template}=row.template
 const base={requestId:row.id,queueReference:row.id,label:'Queue receipt: pending advisor contact and vehicle verification, booking and diagnostic spend confirmation. No repairs or payment charges are authorized.',template,quote:structuredClone(row.quote),submission:entered,electronicDisclosures:structuredClone(row.electronicDisclosures),signature:{typedName:entered.typedName,diagnosticConsent:CHECKIN_DIAGNOSTIC_CONSENT,electronicConsent:CHECKIN_ELECTRONIC_CONSENT,identityVerified:false,at:c.now},at:c.now}
 const saved=bump(c.s,'counterIntake',row,{status:'queued',submission:entered,receipt:{...base,sha256:hash(base)}})
 event(c,command,null,row.id,{status:'queued',receiptSha256:saved.receipt.sha256});return saved
}
