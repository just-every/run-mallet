import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {chromium} from '@playwright/test'
import {ArchiveVerifier,ContentVerifier,makePart} from '@runeditrun/rer/modules/portability/format'
import {archive,installation,restore} from '../harness.mjs'
import {handoverInput} from './handover-input.mjs'
import {custodyInput} from './intake-journey.mjs'
import {creditInput,issueCredit} from './refunds-journey.mjs'
import {receivablesFixture} from './receivables-journey.mjs'

async function replaceStatementIntake(backup,statementId,intakeId){
 const manifest=backup[0],content=new ContentVerifier(manifest),archive=new ArchiveVerifier(manifest),parts=[]
 for(const {index,items} of backup.filter(line=>line.kind==='part')){
  const updated=structuredClone(items)
  for(const item of updated){
   if(item.kind==='row'&&item.table==='mallet_records'&&item.row.kind==='arFleetStatement'&&item.row.id===statementId){
    const row=JSON.parse(item.row.value)
    row.vehicles.flatMap(v=>v.repairs).find(r=>r.recordedCustody.status==='recorded').recordedCustody.intake.id=intakeId
    item.row.value=JSON.stringify(row)
   }
   content.add(item)
  }
  const part=await makePart(index,updated)
  archive.add(part)
  parts.push(part)
 }
 return [manifest,...parts,{...backup.at(-1),contentHash:content.digest(),archiveHash:archive.digest()}]
}

export async function fleetStatementJourney(){
 const h=await installation({network:true,secureNetwork:true,assets:true})
 let browser
 try{
  const {account,driver,manager,i1,i2,invoice}=await receivablesFixture(h)
  const advisor=await h.person('statement-advisor@example.test','admin')
  await h.stepUp()
  const evidence='Owner reviewed the fleet manager’s net terms and purchase order'
  const approveTerms=account=>h.command('ar.terms',{accountId:account.id,version:account.version,days:30,limitCents:100000,active:true,consent:true,evidence})
  const assign=(invoice,terms)=>h.command('ar.invoice',{invoiceId:invoice.id,version:invoice.version,termsId:terms.id,authorizerId:manager.id,po:'=PO-'+invoice.number,evidence})
  const terms=await approveTerms(account)
  const issue={accountId:account.id,version:account.version,reference:randomUUID()}
  await h.command('ar.issueFleetStatement',issue,{status:409})
  const a1=await assign(i1,terms),a2=await assign(i2,terms)
  const doc=await h.command('invoice.issue',{invoiceId:i1.id,version:i1.version,reference:'fleet-statement-term-invoice',warrantyTerms:'Reviewed shop terms',confirm:'issue-invoice'})
  const sent=await h.command('invoice.send',{documentId:doc.id,version:doc.version,to:manager.email,consentEvidence:'Fleet accounts requested this term invoice',consent:true,confirm:'email-invoice'})
  assert.equal(sent.status,'accepted')
  assert.equal(doc.snapshot.accountTerms.assignmentId,a1.id)
  assert.ok(h.messages.at(-1).text.includes(a1.po))

  const other=await h.command('customer.save',{name:'Another fleet',kind:'fleet',contactIds:[manager.id],payerId:manager.id,billingContactId:manager.id,authorizerId:manager.id,taxStatus:'standard'})
  let otherVan=await h.command('asset.create',{customerName:other.name,label:'Other fleet van',identifier:'other-fleet-statement-van'})
  otherVan=await h.command('customer.linkAsset',{assetId:otherVan.id,version:otherVan.version,customerId:other.id,customerVersion:other.version,reason:'Confirmed the other fleet owns this van'})
  const otherInvoice=await invoice(3,otherVan)
  await assign(otherInvoice,await approveTerms(other))
  const firstJob=(await h.state()).records.job.find(j=>j.id===i1.jobId)
  const firstVan=(await h.state()).records.asset.find(a=>a.id===firstJob.assetId)
  const laterVisit=await invoice(4,firstVan)

  const secondJob=(await h.state()).records.job.find(j=>j.id===i2.jobId)
  const intake=await h.command('intake.record',{...custodyInput(secondJob),capturedAt:'2026-09-30T07:15:00Z',signedBy:driver.name})
  const release=await handoverInput(h,i2.jobId,account.name,{intake})
  delete release.overrideId
  const collected=await h.command('flow.collect',{...release,termsAssignmentId:a2.id})
  const handover=(await h.state()).records.handover.find(r=>r.id===collected.collection.handoverId)
  const pay=(amountCents,reference)=>h.command('payment.record',{invoiceId:i1.id,version:i1.version,amountCents,method:'check',reference,evidence:'Staff allocated this recorded fleet check'})
  await pay(6000,'fleet-statement-partial')
  const credit=await issueCredit(h,creditInput(i1,null,'fleet-statement-credit',i1.lines[0],0.2))
  assert.equal(credit.totals.totalCents,2200)
  await h.command('ar.issueFleetStatement',issue,{as:advisor.cookie,status:403})
  await h.command('ar.issueFleetStatement',issue,{as:'',status:401})

  const beforeIssue=await h.state(),mailCount=h.messages.length
  browser=await chromium.launch({headless:true,args:['--no-sandbox']})
  const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:1000}})
  await context.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const page=await context.newPage(),ledger='/app/receivables?'+new URLSearchParams({accountId:account.id,asOf:'2099-01-02'})
  await page.goto(h.origin+ledger)
  const submit=page.getByRole('button',{name:'Issue fleet statement',exact:true})
  const reference=await page.locator('form:has(button:text-is("Issue fleet statement")) input[name=reference]').inputValue()
  await submit.click()
  await page.waitForURL('**/app/receivables/statements/*')
  const pagePath=new URL(page.url()).pathname,apiPath='/api/mallet'+pagePath.slice('/app'.length),downloadPath=apiPath+'?format=csv'
  const statement=await h.api(apiPath)
  assert.equal(statement.accountId,account.id)
  assert.equal(statement.issuedOn,statement.issuedAt.slice(0,10))
  assert.ok(statement.issuedOn<'2099-01-02','The live ageing date cannot change the statement issue date')
  assert.deepEqual(statement.vehicles.map(v=>v.vehicle),['Fleet van 1','Fleet van 2'])
  assert.deepEqual(statement.vehicles.map(v=>v.identifier),['synthetic-mallet-ar-1','synthetic-mallet-ar-2'])
  const [van1,van2]=statement.vehicles
  assert.deepEqual(van1.repairs.map(r=>r.invoiceId),[i1.id])
  assert.deepEqual(van2.repairs.map(r=>r.invoiceId),[i2.id])
  assert.deepEqual(van1.totals,{invoicedCents:11000,creditedCents:2200,paidCents:3800,excessAppliedCents:0,outstandingCents:5000})
  assert.deepEqual(van2.totals,{invoicedCents:11000,creditedCents:0,paidCents:0,excessAppliedCents:0,outstandingCents:11000})
  assert.deepEqual(statement.totals,{invoicedCents:22000,creditedCents:2200,paidCents:3800,excessAppliedCents:0,outstandingCents:16000})
  for(const [key,total] of Object.entries(statement.totals))assert.equal(total,van1.totals[key]+van2.totals[key],key+' ties to both vehicles')
  assert.equal(van1.repairs[0].downtime.from,firstJob.startAt)
  assert.equal(van1.repairs[0].downtime.to,firstJob.completedAt)
  assert.equal(van1.repairs[0].recordedCustody.status,'unknown')
  assert.equal(van2.repairs[0].recordedCustody.from,intake.capturedAt)
  assert.equal(van2.repairs[0].recordedCustody.to,handover.at)
  assert.equal(van2.repairs[0].recordedCustody.handover.id,handover.id)
  assert.deepEqual(await h.command('ar.issueFleetStatement',{...issue,reference}),statement,'Replaying the native form reference returns the issued snapshot')
  const afterIssue=await h.state()
  assert.equal(afterIssue.records.arFleetStatement.length,1)
  for(const kind of ['arInvoice','invoice','payment','creditNote','handover'])assert.deepEqual(afterIssue.records[kind],beforeIssue.records[kind],kind)
  assert.equal(h.messages.length,mailCount)

  for(const [index,invoice] of [i1,i2].entries()){
   const repair=page.getByRole('link',{name:'Open repair',exact:true}).nth(index)
   assert.equal(await repair.getAttribute('href'),'/app/jobs/'+invoice.jobId)
   assert.equal((await h.request(await repair.getAttribute('href'))).status,200)
  }
  await page.getByText('Inspect custody and invoice sources',{exact:true}).click()
  assert.equal(await page.getByRole('link',{name:'Signed before-condition intake',exact:true}).getAttribute('href'),'/app/jobs/'+i2.jobId+'/intake#intake-'+intake.id)
  assert.equal(await page.getByRole('link',{name:'Documented handover',exact:true}).getAttribute('href'),'/app/jobs/'+i2.jobId+'/return#handover-receipt')
  assert.ok(await page.getByText(/Booked start to recorded completion/).isVisible())
  assert.ok(await page.getByText('Vehicle identifier synthetic-mallet-ar-1',{exact:true}).isVisible())
  const download=page.waitForEvent('download')
  await page.getByRole('link',{name:'Download statement CSV',exact:true}).click()
  const file=await download
  assert.equal(file.suggestedFilename(),`mallet-fleet-statement-${statement.issuedOn}-${statement.id}.csv`)
  const bytes=await readFile(await file.path(),'utf8')
  assert.ok(bytes.includes(h.origin+'/app/jobs/'+i1.jobId))
  assert.ok(bytes.includes(h.origin+'/app/jobs/'+i2.jobId+'/return#handover-receipt'))
  assert.ok(bytes.includes('"\'=PO-'+i1.number+'"'),'Spreadsheet formula prefixes are quoted as text')
  assert.match(bytes,/"Vehicle total".*"Fleet van 1".*"11000","2200","3800","0","5000"/)
  assert.match(bytes,/"Vehicle total".*"Fleet van 2".*"11000","0","0","0","11000"/)
  assert.match(bytes,/"Fleet total".*"22000","2200","3800","0","16000"/)
  assert.match(bytes,/"Vehicle total".*"Fleet van 1".*,"synthetic-mallet-ar-1"/)
  assert.doesNotMatch(bytes,/Another fleet|Other fleet van/)

  for(const [as,status] of [[advisor.cookie,403],['',401]]){
   assert.equal((await h.request(apiPath,{as})).status,status)
   assert.equal((await h.request(downloadPath,{as})).status,status)
   assert.equal((await h.request(pagePath,{as})).status,status===401?303:403)
  }
  assert.equal((await h.state({as:advisor.cookie})).records.arFleetStatement,undefined)

  await pay(5000,'fleet-statement-later')
  assert.deepEqual(await h.api(apiPath),statement)
  assert.equal(await (await h.request(downloadPath)).text(),bytes)
  await page.setViewportSize({width:390,height:1000})
  await page.reload()
  assert.ok(await page.getByRole('heading',{name:'Fleet total',exact:true}).isVisible())
  assert.equal(await page.getByText('Open balance $160.00',{exact:true}).count(),1)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'The issued statement fits the mobile viewport')
  await page.getByRole('link',{name:'Back to commercial receivables',exact:true}).click()
  assert.equal(await page.getByRole('link',{name:statement.issuedOn+' fleet statement',exact:true}).getAttribute('href'),pagePath)
  const recent=await h.command('ar.issueFleetStatement',issue)
  assert.equal(recent.totals.outstandingCents,11000)
  const firstIntake=await h.command('intake.record',{...custodyInput(firstJob),capturedAt:'2026-09-30T07:15:00Z',signedBy:driver.name})
  await assign(laterVisit,terms)
  const grouped=await h.command('ar.issueFleetStatement',{...issue,reference:randomUUID()})
  assert.deepEqual(new Set(grouped.vehicles[0].repairs.map(r=>r.invoiceId)),new Set([i1.id,laterVisit.id]))
  assert.equal(grouped.vehicles[0].totals.outstandingCents,11000)
  assert.equal(grouped.vehicles[0].repairs.find(r=>r.invoiceId===i1.id).recordedCustody.status,'open')
  const otherStatement=await h.command('ar.issueFleetStatement',{...issue,accountId:other.id,version:other.version})
  assert.deepEqual(otherStatement.vehicles.flatMap(v=>v.repairs.map(r=>r.invoiceId)),[otherInvoice.id])
  const packageFor=customerId=>h.command('customer.export',{customerId})
  const fleetExport=await packageFor(account.id),otherExport=await packageFor(other.id)
  assert.deepEqual(fleetExport.records.arFleetStatement.find(row=>row.id===statement.id),statement)
  assert.deepEqual(otherExport.records.arFleetStatement,[otherStatement])

  const backup=await archive(h)
  const fresh=await installation()
  try{
   assert.equal((await fresh.request(downloadPath)).status,404,'Another installation cannot read this statement')
   await restore(fresh,backup)
   assert.deepEqual(await fresh.api(apiPath),statement,'Restore retains the exact dated statement')
   assert.deepEqual(await fresh.api('/api/mallet/receivables/statements/'+grouped.id),grouped)
   assert.equal(await (await fresh.request(downloadPath)).text(),bytes.replaceAll(h.origin,fresh.origin))
  }finally{await fresh.close()}
  const refused=await installation()
  try{
   const result=await restore(refused,await replaceStatementIntake(backup,statement.id,firstIntake.id),{status:409})
   assert.match(result.error,/^mallet_graph:finance_ar_fleet_statement_intake$/)
   assert.equal((await refused.state()).records.arFleetStatement,undefined)
  }finally{await refused.close()}
 }finally{await browser?.close();await h.close()}
}
