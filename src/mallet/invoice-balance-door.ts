import {runtimeBindings,type Bindings} from '../auth.server'
import {digest,HttpError,human,type Actor,type Authority} from './auth'
import {integer,rows,text,type State} from './model'
import {invoiceBalance} from './payments'
import {audit} from './strong-auth/store'
import {customerInvoiceBalance} from './ui/invoice-documents'
import {page} from './ui/shell'

const path='/balance/'
const lifetime=7*24*60*60*1000
const invoiceSource=`mallet_records invoice
 JOIN mallet_records job ON job.kind='job' AND job.id=json_extract(invoice.value,'$.jobId')
 JOIN mallet_records asset ON asset.kind='asset' AND asset.id=json_extract(job.value,'$.assetId')`
const shareable=`invoice.kind='invoice' AND json_extract(invoice.value,'$.status') IN ('approved','exported')
 AND json_extract(asset.value,'$.privacyErasedAt') IS NULL
 AND NOT EXISTS(SELECT 1 FROM mallet_records account WHERE account.kind='customerAccount'
  AND account.id IN (json_extract(invoice.value,'$.billing.accountId'),json_extract(asset.value,'$.customerAccountId'))
  AND json_extract(account.value,'$.privacyErasedAt') IS NOT NULL)`

export async function createInvoiceBalanceLink(env:Bindings,actor:Actor,authority:Authority,input:any){
 if(!human(actor))throw new HttpError(403,'manager_required')
 const invoiceId=text(input.invoiceId,'invoiceId'),version=integer(input.version,'version',1,Number.MAX_SAFE_INTEGER)
 const instructions=text(input.instructions,'In-person payment instructions',1000)
 const token=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
 const expiresAt=Date.now()+lifetime,hash=await digest(token)
 try{
  await env.DB.batch([
   env.DB.prepare(`INSERT INTO mallet_invoice_balance_links(invoice_id,invoice_revision,token_hash,expires_at,instructions)
    SELECT invoice.id,json_extract(invoice.value,'$.revision'),?,?,?
    FROM ${invoiceSource} WHERE ${shareable} AND invoice.id=? AND invoice.revision=? AND (${authority.sql})
    ON CONFLICT(invoice_id) DO UPDATE SET invoice_revision=excluded.invoice_revision,token_hash=excluded.token_hash,
    expires_at=excluded.expires_at,instructions=excluded.instructions`).bind(hash,expiresAt,instructions,invoiceId,version,...authority.params),
   env.DB.prepare('INSERT INTO mallet_assert(ok) VALUES(changes())'),
   audit(env.DB,actor.id,'invoice.balanceLink.created',{invoiceId,expiresAt}),
   env.DB.prepare('DELETE FROM mallet_assert')
  ])
 }catch(error){
  if(/CHECK constraint failed.*(?:mallet_assert|ok)/i.test(String(error)))throw new HttpError(409,'invoice_balance_link_unavailable','Refresh and choose a current approved invoice before sharing its balance.')
  throw error
 }
 return {url:env.AUTH_ORIGIN+path+token,expiresAt}
}

export async function invoiceBalanceResponse(request:Request,original:Bindings):Promise<Response|null>{
 const url=new URL(request.url)
 if(!url.pathname.startsWith(path))return null
 const env=runtimeBindings(original),token=url.pathname.slice(path.length)
 const view=async(body:string,status=200)=>{
  const response=await page('Repair balance',body,undefined,status)
  response.headers.set('referrer-policy','no-referrer')
  response.headers.set('x-robots-tag','noindex, nofollow')
  if(status===405)response.headers.set('allow','GET, HEAD')
  return request.method==='HEAD'?new Response(null,{status,headers:response.headers}):response
 }
 const unavailable='<p>This balance link is unavailable. Ask the shop for a new link.</p>'
 if(url.origin!==env.AUTH_ORIGIN||(request.headers.has('host')&&request.headers.get('host')?.toLowerCase()!==url.host.toLowerCase()))return view(unavailable,404)
 if(!['GET','HEAD'].includes(request.method))return view(unavailable,405)
 if(!/^[A-Za-z0-9_-]{43}$/.test(token))return view(unavailable,404)
 // Read the capability and its invoice ledger in one snapshot, including any recorded ACH returns.
 const {results}=await env.DB.prepare(`WITH linked AS (
  SELECT invoice.id,invoice.value,link.instructions FROM ${invoiceSource}
  JOIN mallet_invoice_balance_links link ON link.invoice_id=invoice.id
  WHERE ${shareable} AND link.token_hash=? AND link.expires_at>?
   AND link.invoice_revision=json_extract(invoice.value,'$.revision')
 )
 SELECT 'invoice' AS kind,value,instructions FROM linked
 UNION ALL
 SELECT r.kind,r.value,NULL FROM linked JOIN mallet_records r ON json_extract(r.value,'$.invoiceId')=linked.id
 WHERE r.kind IN ('payment','creditNote','refund','stripeReturn')`).bind(await digest(token),Date.now())
  .all<{kind:string;value:string;instructions:string|null}>()
 const link=results.find(r=>r.kind==='invoice')
 if(!link)return view(unavailable,404)
 const state:State={version:0,records:{}}
 for(const row of results)rows(state,row.kind).push(JSON.parse(row.value))
 const invoice=rows(state,'invoice')[0]!
 return view(customerInvoiceBalance(invoice,invoiceBalance(state,invoice),link.instructions!))
}
