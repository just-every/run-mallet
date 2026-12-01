import type {Bindings} from '../auth.server'
import {HttpError,type Identity} from './auth'
import {isManualRefundTender,refundableParts,type CreditPreview} from './credits'
import {execute,find,load,rows,text} from './model'
import {requireStepUp} from './strong-auth/gate'
import {open,seal} from './strong-auth/secret-box'
import {invoiceRefundReview} from './ui/invoice-documents'

export const invoiceRefundActions=['invoiceRefund.preview','invoiceRefund.issue','invoiceRefund.record']
const purpose='invoice-refund-review'

export async function invoiceRefundAction(env:Bindings,auth:Identity,command:string,form:FormData,invoiceId:string){
 const {actor,session}=auth
 if(actor.role!=='owner'||!session)throw new HttpError(403,'owner_required')
 const s=await load(env.DB),invoice=find(s,'invoice',invoiceId)
 if(command==='invoiceRefund.preview'){
  const part=refundableParts(s,invoice).find(p=>JSON.stringify(p.source)===form.get('part'))
  if(!part)throw new HttpError(409,'CREDIT_LINE','Choose an available part on this invoice.')
  const payment=rows(s,'payment').find(p=>p.id===form.get('paymentId')&&p.invoiceId===invoice.id&&isManualRefundTender(p.method))
  if(!payment)throw new HttpError(409,'CREDIT_PAYMENT','Choose a manual tender recorded on this invoice.')
  const input={invoiceId:invoice.id,version:Number(form.get('version')),lines:[{...part.source,quantity:Number(form.get('quantity'))}],
   destination:'original-tender',paymentId:payment.id,reference:crypto.randomUUID(),reason:text(form.get('reason'),'return reason',2000),
   consentEvidence:text(form.get('consentEvidence'),'customer refund instruction',2000)}
  const review:CreditPreview=await execute(env.DB,actor,'credit.preview',input,auth.authority)
  const proof=await seal(env,purpose,session.id,new TextEncoder().encode(JSON.stringify({input,review})))
  return invoiceRefundReview(review,payment,input,proof)
 }
 const authority=requireStepUp(auth)
 if(command==='invoiceRefund.issue'){
  const reviewRequired=()=>new HttpError(409,'CREDIT_REVIEW','Preview the credit note again before issuing it.')
  let approved
  try{approved=JSON.parse(new TextDecoder().decode(await open(env,purpose,session.id,String(form.get('proof')??''))))}
  catch{throw reviewRequired()}
  if(approved.input.invoiceId!==invoice.id)throw reviewRequired()
  await execute(env.DB,actor,'credit.issue',{...approved.input,review:approved.review,confirm:form.get('confirm')},authority)
 }else{
  const refund=rows(s,'refund').find(r=>r.id===form.get('refundId')&&r.invoiceId===invoice.id&&isManualRefundTender(r.method))
  if(!refund)throw new HttpError(404,'not_found')
  const version=Number(form.get('version'))
  await execute(env.DB,actor,'refund.record',{refundId:refund.id,version,status:form.get('status'),evidence:form.get('evidence'),
   reference:`invoice-refund:${refund.id}:${version}`,confirm:form.get('confirm')},authority)
 }
}
