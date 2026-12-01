import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {run} from '../harness.mjs'

const door='/api/mallet/imports/'
const inputFor=csv=>({source:'tekmetric',csvBase64:Buffer.from(csv).toString('base64')})

async function finish(h,action,job,terminal){
 for(let i=0;i<30&&job.state!==terminal;i++)job=await h.api(door+action,{id:job.id})
 assert.equal(job.state,terminal)
 return job
}

export function tekmetricImportJourney(){
 return run(async h=>{
  const contents=await readFile(new URL('../fixtures/tekmetric/customers.csv',import.meta.url),'utf8')
  const input=inputFor('\uFEFF'+contents.replace(/\n/g,'\r\n'))
  const setup=await h.mf.dispatchFetch(h.origin+'/setup',{
   method:'POST',headers:{cookie:h.owner,origin:h.origin},redirect:'manual',
   body:new URLSearchParams({confirm:'yes',ratePercent:'7.5',partsTaxable:'yes'}),
  })
  assert.equal(setup.status,303)
  const moveIn=await h.request('/app/move-in')
  assert.match(await moveIn.text(),/Preview Tekmetric import/)
  const form=new FormData()
  form.set('csvFile',new Blob([Buffer.from(input.csvBase64,'base64')],{type:'text/csv'}),'customer-list.csv')
  const upload=new Request(h.origin+'/app/move-in/preview',{method:'POST',body:form})
  const posted=await h.mf.dispatchFetch(upload.url,{
   method:'POST',headers:{cookie:h.owner,origin:h.origin,'content-type':upload.headers.get('content-type')},
   body:new Uint8Array(await upload.arrayBuffer()),redirect:'manual',
  })
  const html=await posted.text()
  assert.equal(posted.status,200,html.match(/role="alert">([^<]+)/)?.[1])
  assert.match(html,/12 customer accounts · 12 contacts/)
  assert.match(html,/CSV line 15 repeats line 2/)
  assert.match(html,/Retained in the CSV and source rows only: address1, address2, city, created date, state, zip/)
  const fingerprint=html.match(/name="fingerprint" value="([a-f0-9]{64})"/)?.[1]
  assert.ok(fingerprint)
  assert.equal((await h.state()).records.customerAccount,undefined)

  const changed=inputFor(contents.replace('Monarch Courier','Monarch Delivery'))
  assert.equal((await h.api(door+'apply',{...changed,fingerprint},{status:409})).error,'IMPORT_REVIEW_CHANGED')
  const csvBase64=html.match(/name="csvBase64" value="([^"]+)"/)?.[1]
  assert.equal(csvBase64,input.csvBase64)
  const apply=new URLSearchParams({source:'tekmetric',csvBase64,fingerprint,confirm:'yes'})
  const saved=await h.mf.dispatchFetch(h.origin+'/app/move-in/apply',{
   method:'POST',headers:{cookie:h.owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:apply.toString(),redirect:'manual',
  })
  assert.equal(saved.status,303,await saved.text())
  const id=new URL(saved.headers.get('location'),h.origin).searchParams.get('id')
  const journal=()=>h.api(door+'journal?id='+id)
  const first=(await journal()).job
  assert.equal(first.state,'applying')
  const job=await finish(h,'resume',first,'completed')
  const reviewed=await journal()
  assert.equal(reviewed.originals[0].original.base64,input.csvBase64)
  const draft=reviewed.plan.entries.find(entry=>entry.source.kind==='customer'&&entry.source.location.row===2)
  assert.equal(draft.source.payload['created date'],'4/9/2024')
  assert.equal(draft.source.payload.zip,'01301')
  const {records}=await h.state()
  assert.equal(records.customerAccount.length,12)
  assert.equal(records.contact.length,12)
  const zoe=records.customerAccount.find(account=>account.name==='Zoë Muñoz')
  assert.equal(zoe.notes,'Uses the "after hours" box, on Oak Street.')
  const river=records.customerAccount.find(account=>account.name==='River "North" Electric, LLC')
  assert.equal(river.kind,'business')
  const ana=records.contact.find(contact=>contact.id===river.billingContactId)
  assert.deepEqual([ana.name,ana.email,ana.phone,ana.communication],['Ana Ríos','ana@example.test','413-555-0151','none'])
  const monarch=records.customerAccount.find(account=>account.name==='Monarch Courier')
  assert.equal(records.contact.find(contact=>contact.id===monarch.billingContactId).email,'')
  assert.equal(records.customerAccount.filter(account=>account.name==='Sam Patel').length,2)
  assert.match(records.customerAccount.find(account=>account.name==='María del Valle').notes,/desk\.\r?\nCustomer/)
  const results=await h.api('/api/mallet/accounts?q=4135550151')
  assert.deepEqual(results.accounts.map(account=>account.id),[river.id])
  assert.deepEqual(await h.api(door+'apply',{...input,fingerprint}),job)
  assert.deepEqual((await h.state()).records,records)

  const member=await h.person('unrelated-tech@example.test','member')
  await h.api(door+'preview',input,{as:member.cookie,status:403})
  await h.api(door+'journal?id='+id,undefined,{as:member.cookie,status:403})
  await run(async other=>{
   assert.equal((await other.api(door+'journal?id='+id,undefined,{status:409})).error,'IMPORT_JOB_NOT_FOUND')
   assert.equal((await other.state()).records.customerAccount,undefined)
   const ownInput=inputFor('First Name,Last Name,Email\nMarta,Silva,marta@example.test\n')
   const own=await other.api(door+'preview',ownInput)
   await other.api(door+'apply',{...ownInput,fingerprint:own.fingerprint})
   assert.deepEqual((await other.state()).records.customerAccount.map(account=>account.name),['Marta Silva'])
  })
  const undo=await h.api(door+'undo',{id})
  assert.equal(undo.state,'undoing')
  const remaining=(await h.state()).records
  assert.equal((await h.api(door+'resume',{id},{status:409})).error,'IMPORT_ALREADY_REVERSING')
  assert.deepEqual((await h.state()).records,remaining)
  await finish(h,'undo',undo,'undone')
  assert.equal((await h.state()).records.customerAccount,undefined)
  assert.equal((await h.state()).records.contact,undefined)
 })
}

export function tekmetricImportCorrections(){
 return run(async h=>{
  const bad=inputFor('Customer ID,Customer Name,Customer Email\n094,,a@example.test\n095,Bad Email,broken\n')
  const preview=await h.api(door+'preview',bad)
  assert.deepEqual(preview.diagnostics.filter(item=>item.severity==='error').map(item=>item.location.row),[2,3])
  assert.equal((await h.api(door+'apply',{...bad,fingerprint:preview.fingerprint},{status:409})).error,'IMPORT_DIAGNOSTICS')
  const conflict=inputFor('Customer ID,Customer Name,Customer Email\n094,Kei Ono,kei@example.test\n094,Another Name,kei@example.test\n')
  assert.match((await h.api(door+'preview',conflict,{status:400})).message,/lines 2 and 3/)
  assert.equal((await h.api(door+'preview',inputFor('Name,Email\n"Unclosed,ke@example.test'),{status:400})).error,'IMPORT_CSV_SYNTAX')
  assert.equal((await h.api(door+'preview',inputFor('Name,Email\nKen'),{status:400})).error,'IMPORT_CSV_COLUMNS')
  assert.equal((await h.state()).records.customerAccount,undefined)
  const valid=inputFor('Customer ID,Customer Name,Customer Email\n094,Kei Ono,kei@example.test\n')
  const alternate=inputFor('Customer ID,Name,Email,Primary Email,Type\n094,Kei Ono,kei@example.test,alternate@example.test,other\n')
  const reviewedAlternate=await h.api(door+'preview',alternate)
  assert.match(reviewedAlternate.diagnostics.find(item=>item.code==='ALTERNATE_COLUMNS').message,/line 2.*primary email, type/)
  assert.equal(reviewedAlternate.plan.entries.find(entry=>entry.source.kind==='customer').source.payload['primary email'],'alternate@example.test')
  const reviewed=await h.api(door+'preview',valid)
  const job=await finish(h,'resume',await h.api(door+'apply',{...valid,fingerprint:reviewed.fingerprint}),'completed')
  const amended=inputFor('Customer ID,Customer Name,Customer Email\n094,Kei Ono,new@example.test\n')
  assert.equal((await h.api(door+'preview',amended,{status:409})).error,'IMPORT_CSV_EXISTING')
  const [account]=(await h.state()).records.customerAccount
  const asset=await h.command('asset.create',{label:'2018 Honda Fit',identifier:'TEST-100',customerName:account.name,customerEmail:''})
  await h.command('customer.linkAsset',{assetId:asset.id,version:asset.version,customerId:account.id,customerVersion:account.version,reason:'Owner verified the customer'})
  assert.equal((await h.api(door+'undo',{id:job.id},{status:409})).error,'IMPORT_CUSTOMER_IN_USE')
  assert.equal((await h.state()).records.asset[0].customerAccountId,account.id)
  assert.deepEqual((await h.state()).records.customerAccount,[account])
 })
}

export function tekmetricEditedUndo(){
 return run(async h=>{
  const csv=['Customer ID,Name,Email',...Array.from({length:12},(_,i)=>`${i},Account ${i},person${i}@example.test`)].join('\n')
  const input=inputFor(csv),reviewed=await h.api(door+'preview',input)
  const job=await finish(h,'resume',await h.api(door+'apply',{...input,fingerprint:reviewed.fingerprint}),'completed')
  const first=(await h.state()).records.contact.find(contact=>contact.name==='Account 0')
  await h.command('contact.save',{...first,contactId:first.id,phone:'555-0101'})
  const before=(await h.state()).records
  assert.equal((await h.api(door+'preview',input)).diagnostics.find(item=>item.code==='EXISTING_JOB').severity,'warning')
  assert.deepEqual(await h.api(door+'apply',{...input,fingerprint:reviewed.fingerprint}),job)
  const overlap=inputFor(csv+'\n999,New Account,new@example.test')
  assert.equal((await h.api(door+'preview',overlap,{status:409})).error,'IMPORT_CSV_NATIVE_CONFLICT')
  assert.equal((await h.api(door+'undo',{id:job.id},{status:409})).error,'NATIVE_EDIT_CONFLICT')
  assert.deepEqual((await h.state()).records,before)
  assert.equal((await h.api(door+'journal?id='+job.id)).job.state,'completed')
 })
}

export function tekmetricLargerRegister(){
 return run(async h=>{
  const rows=Array.from({length:120},(_,i)=>`Customer ${i},person${i}@example.test`)
  const input=inputFor(['Name,Email',...rows].join('\n'))
  const {fingerprint,counts}=await h.api(door+'preview',input)
  assert.equal(counts.effects,240)
  const job=await h.api(door+'apply',{...input,fingerprint})
  assert.equal(job.state,'applying')
  await finish(h,'resume',job,'completed')
  assert.equal((await h.state()).records.customerAccount.length,120)
 })
}

export function tekmetricImportErasure(){
 return run(async h=>{
  const input=inputFor('Company,First Name,Last Name,Phone,Email,Notes\n,Jo,Marin,555-0134,jo@example.test,Private entry\n,Other,Customer,,other@example.test,Keep this entry\n')
  const preview=await h.api(door+'preview',input)
  const job=await finish(h,'resume',await h.api(door+'apply',{...input,fingerprint:preview.fingerprint}),'completed')
  const accounts=(await h.state()).records.customerAccount
  const jo=accounts.find(account=>account.name==='Jo Marin'),other=accounts.find(account=>account.name==='Other Customer')
  const revisedInput=inputFor('Company,First Name,Last Name,Phone,Email,Notes\n,Jo,Marin,555-0134,jo@example.test,Private entry\n,Another,Customer,,another@example.test,Unrelated entry\n')
  const revised=await h.api(door+'preview',revisedInput)
  assert.match(revised.diagnostics.find(item=>item.code==='REUSED_CUSTOMERS').message,/1 customer row/)
  const revisedJob=await finish(h,'resume',await h.api(door+'apply',{...revisedInput,fingerprint:revised.fingerprint}),'completed')
  const exported=await h.command('customer.export',{customerId:jo.id})
  assert.deepEqual(exported.imports.map(entry=>entry.jobId).sort(),[job.id,revisedJob.id].sort())
  assert.match(JSON.stringify(exported.imports),/Private entry/)
  assert.doesNotMatch(JSON.stringify(exported.imports),/(?:other|another)@example\.test/)
  const replacement=await h.command('contact.save',{name:'Replacement contact',communication:'none'})
  await h.command('customer.save',{...jo,customerId:jo.id,contactIds:[replacement.id],payerId:replacement.id,billingContactId:replacement.id})
  const plan=await h.command('retention.preview',{customerId:jo.id})
  assert.equal(plan.counts.importProfiles,2)
  await h.command('customer.erase',{customerId:jo.id,fingerprint:plan.fingerprint,consent:true,confirm:'ERASE',
   reason:'Test erasure',consentEvidence:'Recorded owner approval'})
  const journal=await h.api(door+'journal?id='+job.id)
  assert.equal(journal.originals[0].original.reason,'unavailable-after-erasure')
  assert.doesNotMatch(JSON.stringify(journal),/Private entry|jo@example\.test|Jo Marin/)
  assert.match(JSON.stringify(journal),/other@example\.test/)
  const revisedJournal=await h.api(door+'journal?id='+revisedJob.id)
  assert.equal(revisedJournal.originals[0].original.reason,'unavailable-after-erasure')
  assert.doesNotMatch(JSON.stringify(revisedJournal),/Private entry|jo@example\.test|Jo Marin/)
  assert.match(JSON.stringify(revisedJournal),/another@example\.test/)
  const state=(await h.state()).records
  assert.deepEqual(state.customerAccount.find(account=>account.id===other.id),other)
  assert.equal(state.customerAccount.find(account=>account.id===jo.id).name,'Erased customer')
  assert.equal(state.contact.find(contact=>contact.id===jo.billingContactId).email,'')
  await h.api(door+'apply',{...input,fingerprint:preview.fingerprint},{status:409})
 })
}
