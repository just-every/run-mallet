import {runtimeBindings,type Bindings} from '../auth.server'
import {digest,human,type Actor,type Authority} from './auth'
import {execute,expectVersion,fail,find,load,MalletError,rows} from './model'
import {declinedMileageOpen,declinedMileageReplyCommand} from './declined-work-review'
import {assertion} from './media/storage'
import {e,field} from './ui/common'
import {page} from './ui/shell'

async function screen(path:string,withdrawn:boolean,status=200){
 const response=await page('Declined-work email permission',`<section class="card">${withdrawn?'<p>Your permission is withdrawn. Pending and future declined-work emails to this recipient are stopped.</p>':`<p>You can stop declined-work follow-up emails. This does not cancel an appointment or change any repair decision.</p><form method="post" action="${path}"><button type="submit" name="action" value="withdraw">Stop declined-work emails</button></form>`}</section>`,undefined,status)
 response.headers.set('cache-control','private, no-store');response.headers.set('referrer-policy','same-origin');response.headers.set('x-robots-tag','noindex, nofollow')
 return response
}
async function unavailable(){
 const response=await page('Link not available','<section class="card"><p>This email permission link is not available. Contact your repair shop.</p></section>',undefined,404)
 response.headers.set('cache-control','private, no-store');response.headers.set('referrer-policy','no-referrer');return response
}
/** A private link can only withdraw permission; it reveals no customer or repair data. */
export async function declinedCustomerResponse(request:Request,original:Bindings):Promise<Response|null>{
 const url=new URL(request.url)
 if(url.pathname.startsWith('/declined-mileage/'))return mileageResponse(request,runtimeBindings(original),url)
 if(!url.pathname.startsWith('/declined-email/'))return null
 const match=url.pathname.match(/^\/declined-email\/([A-Za-z0-9_-]{43})$/),env=runtimeBindings(original)
 if(!match||url.origin!==env.AUTH_ORIGIN||request.headers.has('host')&&request.headers.get('host')?.toLowerCase()!==url.host.toLowerCase())return unavailable()
 if(!['GET','HEAD','POST'].includes(request.method))return new Response('Method not allowed',{status:405,headers:{allow:'GET, HEAD, POST'}})
 const hash=await digest(match[1]),found=await env.DB.prepare('SELECT consent_id,outreach_id FROM mallet_declined_withdrawal_tokens WHERE token_hash=?').bind(hash).first<{consent_id:string,outreach_id:string}>()
 if(!found)return unavailable()
 const s=await load(env.DB),consent=rows(s,'declinedConsent').find(r=>r.id===found.consent_id),asset=consent&&rows(s,'asset').find(r=>r.id===consent.assetId)
 if(!consent||!asset||asset.privacyErasedAt||consent.erasureSuppressedAt)return unavailable()
 if(request.method!=='POST')return screen(url.pathname,!!consent.withdrawnAt)
 if(request.headers.get('origin')!==url.origin||request.headers.get('sec-fetch-site')==='cross-site')return new Response('Same-origin form required',{status:403})
 if(!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))return new Response('Form required',{status:415})
 // The form has a single fixed operation and never accepts an identity or record id.
 await request.body?.cancel()
 const authority={sql:'EXISTS(SELECT 1 FROM mallet_declined_withdrawal_tokens WHERE token_hash=? AND consent_id=? AND outreach_id=?)',params:[hash,consent.id,found.outreach_id]}
 try{
  await execute(env.DB,{id:'declined-link:'+consent.id,name:'Private email permission link holder',role:'customer'},'outreach.customerWithdraw',{consentId:consent.id,version:consent.version},authority)
  return screen(url.pathname,true)
 }catch(error:any){if(error.code==='VERSION'||error.code==='CONCURRENT_CHANGE')return new Response(null,{status:303,headers:{location:url.pathname,'cache-control':'no-store'}});return unavailable()}
}

type MileageLink={id:string;declined_work_id:string;ownership_version:number;expires_at:string}
const MILEAGE_LINK_DAYS=7

export async function createDeclinedMileageLink(env:Bindings,actor:Actor,authority:Authority,input:any){
 if(!human(actor))fail('FORBIDDEN','Only the owner or service advisor creates a mileage link.',null,403)
 const state=await load(env.DB),item=find(state,'declinedWork',input.declinedWorkId),job=find(state,'job',input.jobId)
 expectVersion(item,input.itemVersion)
 const asset=declinedMileageOpen(state,item)
 if(!asset||job.assetId!==asset.id)fail('MILEAGE_LINK','A mileage link requires a current customer and a shop-set distance threshold for this service.')
 const id=crypto.randomUUID(),token=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
 const expiresAt=new Date(Date.now()+MILEAGE_LINK_DAYS*86_400_000).toISOString()
 const guard=assertion('('+authority.sql+') AND EXISTS(SELECT 1 FROM mallet_meta WHERE id=1 AND version=?)',[...authority.params,state.version])
 try{
  await env.DB.batch([
   env.DB.prepare(guard.sql).bind(...guard.params!),
   env.DB.prepare(`INSERT INTO mallet_declined_mileage_links(declined_work_id,id,token_hash,asset_id,account_id,ownership_version,expires_at)
     VALUES(?,?,?,?,?,?,?) ON CONFLICT(declined_work_id) DO UPDATE SET id=excluded.id,token_hash=excluded.token_hash,asset_id=excluded.asset_id,
     account_id=excluded.account_id,ownership_version=excluded.ownership_version,expires_at=excluded.expires_at`)
     .bind(item.id,id,await digest(token),asset.id,asset.customerAccountId??null,asset.customerOwnershipVersion??0,expiresAt),
   env.DB.prepare('DELETE FROM mallet_assert')
  ])
 }catch(error){
  if(/CHECK constraint failed.*(?:mallet_assert|ok)/i.test(String(error)))fail('CONCURRENT_CHANGE','Data or session authority changed. Refresh before continuing.')
  throw error
 }
 return {url:env.AUTH_ORIGIN+'/declined-mileage/'+token,expiresAt}
}

async function mileagePage(content:string,status=200){
 const response=await page('Report your odometer reading',`<section class="card">${content}</section>`,undefined,status)
 response.headers.set('cache-control','private, no-store')
 // Keep the token out of Referer while letting browsers send Origin on the form POST.
 response.headers.set('referrer-policy','strict-origin')
 response.headers.set('x-robots-tag','noindex, nofollow')
 return response
}

function mileageForm(path:string,unit:string,service:string,error=''){
 return `${error?'<p role="alert">'+e(error)+'</p>':''}<p>Send your current odometer reading for ${e(service)}. Your advisor will review it for follow-up.</p><form method="post" action="${e(path)}">${field('Odometer reading ('+unit+')','value','number','','required min="0" max="100000000" step="1" inputmode="numeric"')}<button>Send reading</button></form>`
}

async function mileageValue(request:Request){
 const reader=request.body?.getReader(),decoder=new TextDecoder()
 let size=0,body=''
 if(reader){
  try {
   for(;;){
    const {value,done}=await reader.read()
    if(done)break
    size+=value.length
    if(size>256)fail('INPUT','Enter one odometer reading.',null,413)
    body+=decoder.decode(value,{stream:true})
   }
   body+=decoder.decode()
  }finally{await reader.cancel();reader.releaseLock()}
 }
 const values=new URLSearchParams(body).getAll('value')
 if(values.length!==1||!/^\d{1,9}$/.test(values[0])||Number(values[0])>100_000_000)fail('INPUT','Enter an odometer reading from 0 to 100,000,000 in whole numbers.',null,400)
 return Number(values[0])
}

async function mileageResponse(request:Request,env:Bindings,url:URL){
 const match=url.pathname.match(/^\/declined-mileage\/([A-Za-z0-9_-]{43})$/)
 const missing=()=>mileagePage('<p>This mileage link is unavailable. Ask your repair shop for a new link.</p>',404)
 if(!match||url.origin!==env.AUTH_ORIGIN||request.headers.has('host')&&request.headers.get('host')?.toLowerCase()!==url.host.toLowerCase())return missing()
 if(!['GET','HEAD','POST'].includes(request.method))return new Response('Method not allowed',{status:405,headers:{allow:'GET, HEAD, POST','cache-control':'no-store'}})
 const hash=await digest(match[1]),now=new Date().toISOString()
 const link=await env.DB.prepare('SELECT id,declined_work_id,ownership_version,expires_at FROM mallet_declined_mileage_links WHERE token_hash=?').bind(hash).first<MileageLink>()
 if(!link||link.expires_at<=now)return missing()
 const state=await load(env.DB),item=rows(state,'declinedWork').find(r=>r.id===link.declined_work_id)
 const asset=item&&declinedMileageOpen(state,item)
 if(!item||!asset||(asset.customerOwnershipVersion??0)!==link.ownership_version)return missing()
 const received=()=>mileagePage('<p>Reading received. Your advisor will review it.</p>')
 const submitted=rows(state,'declinedMileageReply').some(r=>r.linkId===link.id)
 if(request.method!=='POST')return submitted?received():mileagePage(mileageForm(url.pathname,item.unit,item.line.description))
 if(request.headers.get('origin')!==url.origin||request.headers.get('sec-fetch-site')==='cross-site')return mileagePage('<p>Submit the form from your private mileage link.</p>',403)
 if(request.headers.get('content-type')?.split(';',1)[0]!=='application/x-www-form-urlencoded')return mileagePage('<p>Use the mileage form.</p>',415)
 if(submitted){await request.body?.cancel();return received()}
 const authority={sql:'EXISTS(SELECT 1 FROM mallet_declined_mileage_links WHERE token_hash=? AND id=? AND expires_at>?)',params:[hash,link.id,now]}
 try{
  const value=await mileageValue(request)
  await execute(env.DB,{id:'declined-mileage:'+link.id,name:'Private mileage link holder',role:'customer'},declinedMileageReplyCommand,{declinedWorkId:item.id,linkId:link.id,ownershipVersion:link.ownership_version,value},authority)
  return received()
 }catch(error){
  if(!(error instanceof MalletError))throw error
  if(error.code==='CONCURRENT_CHANGE')return new Response(null,{status:303,headers:{location:url.pathname,'cache-control':'no-store','referrer-policy':'no-referrer'}})
  if(error.status===404)return missing()
  return mileagePage(mileageForm(url.pathname,item.unit,item.line.description,error.message),error.status)
 }
}
