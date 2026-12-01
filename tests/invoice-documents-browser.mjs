import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {localHttps} from './support/local-https.mjs'
import {taxDraftFixture,finishTaxInvoice,taxAccountFixture} from './support/tax-custody-journey.mjs'
import {chromium} from '@playwright/test'
import {archive,installation,restore} from './harness.mjs'
import {mixedDocumentInvoice} from './support/invoice-documents-journey.mjs'
import {creditAccountFixture,creditInput,creditInvoice} from './support/refunds-journey.mjs'

export async function invoiceRefundBrowser(){
 const h=await installation({network:true,assets:true,secureNetwork:true,localhost:true});let browser
 try{
  const setup=await localHttps(h.origin+'/setup',{method:'POST',headers:{Origin:h.origin,Cookie:h.owner,'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=yes&ratePercent=7.5&partsTaxable=yes'})
  assert.equal(setup.status,303)
  const {account}=await creditAccountFixture(h),{invoice,exported}=await creditInvoice(h,account,'1',2)
  const payment=await h.command('payment.record',{invoiceId:invoice.id,version:invoice.version,amountCents:216,method:'cash',reference:'Cash receipt 472',evidence:'Cash received at the counter'})
  await h.command('payment.record',{invoiceId:invoice.id,version:invoice.version,amountCents:216,method:'cash',reference:'Cash receipt 473',evidence:'Second cash payment at the counter'})
  const original=await h.command('invoice.issue',{invoiceId:invoice.id,version:invoice.version,reference:'Original invoice copy',warrantyTerms:'Reviewed terms',confirm:'issue-invoice'})
  const invoiceUrl=h.origin+'/app/invoices/'+invoice.id
  const pdfUrl=h.origin+'/api/mallet/invoice-documents/'+original.id+'.pdf'
  const csvUrl='/api/mallet/exports/'+exported.id,csv=await (await h.request(csvUrl)).text()
  // The refund uses the original 7.5% tax even after the shop changes its rate.
  await h.command('tax.configure',{ratePercent:20,partsTaxable:true,laborTaxable:true})
  await h.stepUp()
  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:900}})
  await context.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const p=await context.newPage(),form=c=>p.locator(`form:has(input[name="command"][value="invoiceRefund.${c}"])`)
  const submission=async c=>form(c).evaluate(f=>Object.fromEntries(new FormData(f)))
  const replay=async values=>p.request.post(h.origin+'/app/actions',{form:values,headers:{Origin:h.origin},maxRedirects:0})
  const fillReturn=async (quantity,available)=>{
   await form('preview').getByLabel('Returned part').selectOption({label:`Returned accessory · ${available} available`})
   await form('preview').getByLabel('Returned quantity').fill(String(quantity))
   await form('preview').getByLabel('Original tender').selectOption(payment.id)
   await form('preview').getByLabel('Return reason').fill('Customer returned one accessory')
   await form('preview').getByLabel('Customer refund instruction').fill('Customer requested a cash refund')
  }
  await p.goto(h.origin+'/app/jobs/'+invoice.jobId)
  await p.getByRole('link',{name:'Refund a returned part',exact:true}).click()
  const pdf=await (await p.request.get(pdfUrl)).body()
  await fillReturn(1,2)
  const before=(await h.state()).records
  await p.getByRole('button',{name:'Preview credit note'}).click()
  assert.match(await p.locator('main').innerText(),/Returned accessory · Quantity 1/)
  assert.match(await p.locator('main').innerText(),/Before tax \$1\.01 · Sales tax reversal \$0\.08 · Total credit \$1\.09/)
  assert.match(await p.locator('main').innerText(),/Original tender Cash · Cash receipt 472/)
  assert.deepEqual((await h.state()).records,before)
  await form('issue').getByRole('checkbox').check()
  const issue=await submission('issue')
  assert.equal((await replay({...issue,confirm:''})).status(),409)
  assert.equal((await replay({...issue,proof:'invalid-review'})).status(),409)
  assert.deepEqual((await h.state()).records,before)
  await p.getByRole('button',{name:'Issue credit note'}).click()
  assert.match(await p.locator('#refunds').innerText(),/Awaiting manual refund/)
  assert.match(await p.locator('#refunds').innerText(),/Refunds recorded \$0\.00/)
  const refundItem=form('record').locator('..')
  assert.match(await refundItem.innerText(),/Returned items Returned accessory × 1/)
  assert.match(await refundItem.innerText(),/Original tender Cash · Cash receipt 472/)
  assert.doesNotMatch(await refundItem.innerText(),/Cash receipt 473/)
  await form('record').getByLabel('Observed refund outcome').selectOption('refunded')
  await form('record').getByLabel('Refund outcome evidence').fill('Handed $1.09 cash to the customer')
  await form('record').getByRole('checkbox').check()
  const record=await submission('record')
  await p.getByRole('button',{name:'Record manual refund'}).click()
  assert.match(await p.locator('#refunds').innerText(),/MC-000001 · \$1\.09 · Cash\s+Refund recorded/)
  assert.match(await p.locator('#refunds [data-invoice-balance]').innerText(),/Credit notes \$1\.09 · Adjusted total \$3\.23 · Recorded tender net of adjustments \$3\.23 · Refunds recorded \$1\.09 · Balance due \$0\.00/)
  assert.equal(await form('record').count(),0)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const after=(await h.state()).records
  assert.equal(after.creditNote.length,1);assert.equal(after.refund.length,1);assert.equal(after.refund[0].history.length,1)
  assert.deepEqual(after.invoice.find(i=>i.id===invoice.id),invoice)
  assert.deepEqual(after.invoiceDocument.find(d=>d.id===original.id),original)
  assert.deepEqual(await (await p.request.get(pdfUrl)).body(),pdf)
  assert.equal(await (await h.request(csvUrl)).text(),csv)

  assert.equal((await replay(issue)).status(),303)
  assert.equal((await replay(record)).status(),303)
  assert.equal((await replay({...record,evidence:'A second cash payment'})).status(),409)
  await p.goto(invoiceUrl+'#refunds')
  await fillReturn(2,1)
  await p.getByRole('button',{name:'Preview credit note'}).click()
  assert.match(await p.getByRole('alert').innerText(),/exceeds the uncredited original quantity/)
  assert.deepEqual((await h.state()).records,after)

  const fresh=await installation()
  try{
   await restore(fresh,await archive(h))
   const restored=(await fresh.state()).records
   for(const kind of ['invoice','invoiceDocument','export','payment','creditNote','refund'])assert.deepEqual(restored[kind],after[kind],kind)
   assert.equal(await (await fresh.request(csvUrl)).text(),csv)
   assert.deepEqual(Buffer.from(await (await fresh.request(new URL(pdfUrl).pathname)).arrayBuffer()),pdf)
  }finally{await fresh.close()}
 }finally{await browser?.close();await h.close()}
}

export async function delegatedInvoiceRefundBrowser(){
 const h=await installation({network:true,assets:true,secureNetwork:true,localhost:true});let browser
 try{
  const setup=await localHttps(h.origin+'/setup',{method:'POST',headers:{Origin:h.origin,Cookie:h.owner,'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=yes&ratePercent=7.5&partsTaxable=yes'})
  assert.equal(setup.status,303)
  const {account}=await creditAccountFixture(h),{invoice}=await creditInvoice(h,account,'1',2)
  const payment=await h.command('payment.record',{invoiceId:invoice.id,version:invoice.version,amountCents:432,method:'check',reference:'Check receipt 108',evidence:'Original check received'})
  const cashier=await h.person('refund-cashier@example.test'),member=await h.person('refund-member@example.test')
  const grant={operatorId:cashier.id,role:'cashier',location:'shop',reason:'Counter refunds for this shop',confirm:'grant-staff'}
  await h.command('staff.grant',{...grant,version:0,refundCents:100})
  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  const context=await browser.newContext({ignoreHTTPSErrors:true})
  await context.addCookies(cashier.cookie.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const p=await context.newPage(),invoiceUrl=h.origin+'/app/invoices/'+invoice.id
  const post=(cookie,form)=>p.request.post(h.origin+'/app/actions',{form,headers:{Origin:h.origin,Cookie:cookie},maxRedirects:0})
  await p.goto(h.origin+'/app/staff')
  await p.getByRole('link',{name:invoice.number,exact:true}).click()
  await p.getByRole('heading',{name:'Refund a returned part',exact:true}).waitFor()
  assert.equal(await p.getByRole('heading',{name:'Issue customer invoice'}).count(),0)
  assert.match(await p.locator('#refunds').innerText(),/Your refund limit is \$1\.00/)
  const preview=p.locator('form:has(input[name="command"][value="invoiceRefund.preview"])')
  const fillPreview=async()=>{
   await preview.getByLabel('Returned part').selectOption({label:'Returned accessory · 2 available'})
   await preview.getByLabel('Returned quantity').fill('1')
   await preview.getByLabel('Original tender').selectOption(payment.id)
   await preview.getByLabel('Return reason').fill('Returned at the counter')
   await preview.getByLabel('Customer refund instruction').fill('Customer asked for a check refund')
  }
  await fillPreview()
  const values=await preview.evaluate(f=>Object.fromEntries(new FormData(f))),before=(await h.state()).records
  assert.equal((await post(member.cookie,values)).status(),403)
  await preview.getByRole('button',{name:'Preview credit note'}).click()
  assert.match(await p.getByRole('alert').innerText(),/exceeds your delegated refund limit/)
  assert.deepEqual((await h.state()).records,before)

  await h.command('staff.grant',{...grant,version:1,refundCents:109})
  const db=await h.mf.getD1Database('DB')
  await db.prepare('UPDATE mallet_session_proofs SET step_up_until=0 WHERE operator_id=?').bind(cashier.id).run()
  await p.goto(invoiceUrl)
  await fillPreview()
  await preview.getByRole('button',{name:'Preview credit note'}).click()
  const issue=p.locator('form:has(input[name="command"][value="invoiceRefund.issue"])')
  await issue.getByRole('checkbox').check()
  const approved=await issue.evaluate(f=>Object.fromEntries(new FormData(f)))
  const pending=(await h.state()).records
  const stepUp=await post(cashier.cookie,approved)
  assert.equal(stepUp.status(),303)
  const stepUpUrl=new URL(stepUp.headers().location,h.origin)
  assert.equal(stepUpUrl.pathname,'/app/security')
  assert.equal(stepUpUrl.searchParams.get('returnTo'),'/app/invoices/'+invoice.id+'#refunds')
  assert.deepEqual((await h.state()).records,pending)

  await h.stepUp(cashier.cookie)
  assert.equal((await post(h.owner,approved)).status(),409,'The review belongs to the session that previewed it')
  await issue.getByRole('button',{name:'Issue credit note'}).click()
  const record=p.locator('form:has(input[name="command"][value="invoiceRefund.record"])')
  const fillOutcome=async()=>{
   await record.getByLabel('Observed refund outcome').selectOption('refunded')
   await record.getByLabel('Refund outcome evidence').fill('Issued check 201 to the customer')
   await record.getByRole('checkbox').check()
  }
  await fillOutcome()
  const outcome=await record.evaluate(f=>Object.fromEntries(new FormData(f)))
  // Native invoices do not duplicate the linked repair's location.
  await db.prepare("UPDATE mallet_records SET value=json_set(value,'$.location','other') WHERE kind='job' AND id=?").bind(invoice.jobId).run()
  const otherLocation=(await h.state()).records
  assert.equal((await p.goto(invoiceUrl)).status(),404)
  await p.goto(h.origin+'/app/staff')
  assert.equal(await p.getByRole('link',{name:invoice.number,exact:true}).count(),0)
  const download=await h.request('/api/mallet/staff/state?download=1',{as:cashier.cookie})
  assert.equal(download.status,200)
  const {records,balances}=await download.json()
  for(const kind of ['invoice','payment','creditNote','refund'])assert.deepEqual(records[kind],[],kind)
  assert.deepEqual(balances,[])
  assert.equal((await post(cashier.cookie,values)).status(),404)
  assert.equal((await post(cashier.cookie,outcome)).status(),404)
  await h.command('credit.preview',creditInput(invoice,payment,'Other location credit'),{as:cashier.cookie,status:403})
  await h.command('refund.record',{...outcome,invoiceId:undefined,version:Number(outcome.version),reference:'Other location outcome'},{as:cashier.cookie,status:403})
  assert.deepEqual((await h.state()).records,otherLocation)
  await db.prepare("UPDATE mallet_records SET value=json_remove(value,'$.location') WHERE kind='job' AND id=?").bind(invoice.jobId).run()

  await db.prepare('UPDATE mallet_session_proofs SET step_up_until=0 WHERE operator_id=?').bind(cashier.id).run()
  const recordStepUp=await post(cashier.cookie,outcome)
  assert.equal(recordStepUp.status(),303)
  assert.equal(new URL(recordStepUp.headers().location,h.origin).pathname,'/app/security')
  assert.deepEqual((await h.state()).records.refund[0].history,[])
  await h.stepUp(cashier.cookie)
  await p.goto(invoiceUrl+'#refunds')
  await fillOutcome()
  await record.getByRole('button',{name:'Record manual refund'}).click()
  assert.match(await p.locator('#refunds').innerText(),/MC-000001 · \$1\.09 · Check\s+Refund recorded/)
  const refunded=(await h.state()).records
  assert.equal(refunded.creditNote.length,1)
  assert.equal(refunded.creditNote[0].by.id,cashier.id)
  assert.equal(refunded.refund[0].history[0].by.id,cashier.id)
  await h.command('staff.revoke',{...grant,version:2,refundCents:109})
  assert.equal((await post(cashier.cookie,approved)).status(),403)
  assert.equal((await p.goto(invoiceUrl)).status(),403)
 }finally{await browser?.close();await h.close()}
}
export async function invoiceDocumentsBrowser(){
 const h=await installation({network:true,assets:true,secureNetwork:true,localhost:true});let browser
 try{
  const setup=await localHttps(h.origin+'/setup',{method:'POST',redirect:'manual',headers:{Origin:h.origin,Cookie:h.owner,'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=yes&ratePercent=7.5&partsTaxable=yes'});assert.equal(setup.status,303)
  const {invoice}=await mixedDocumentInvoice(h)
  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']});const context=await browser.newContext({ignoreHTTPSErrors:true});await context.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const p=await context.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));const dir=process.env.MALLET_C30_PROOF_DIR??'.cache/invoice-documents-browser';await mkdir(dir,{recursive:true})
  const shot=async name=>{for(const width of [1440,390]){await p.setViewportSize({width,height:1000});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' fits '+width);assert.equal(await p.locator('button,a').evaluateAll(nodes=>nodes.filter(n=>n.querySelector('svg')&&!n.textContent.trim()&&!n.getAttribute('data-tooltip')).length),0,'No icon-only control lacks a tooltip');await p.screenshot({path:join(dir,name+'-'+width+'.png'),fullPage:true})}}
  const form=c=>p.locator(`form:has(input[name="command"][value="${c}"])`)
  await p.goto(h.origin+'/app/jobs/'+invoice.jobId);await p.getByRole('link',{name:'Issue, print and email invoice copies'}).click();await shot('invoice-01-review')
  await form('invoice.issue').locator('[name="reference"]').fill('synthetic-mallet-310');await form('invoice.issue').locator('[name="warrantyTerms"]').fill('12 months on supplied parts, subject to shop review.');await form('invoice.issue').getByRole('button',{name:'Issue exact invoice copy'}).click();await p.waitForLoadState('domcontentloaded')
  assert.match(await p.locator('main').innerText(),/45000 miles/);assert.match(await p.locator('main').innerText(),/206.98/);await shot('invoice-02-issued')
  const original=(await h.state()).records.invoiceDocument[0]
  await p.getByRole('link',{name:'Print issued copy'}).click();await p.waitForLoadState('domcontentloaded');assert.match(await p.locator('main').innerText(),/12 months on supplied parts/);await shot('invoice-03-print')
  await p.goto(h.origin+'/app/invoices/'+invoice.id)
  const downloadPromise=p.waitForEvent('download');await p.getByRole('link',{name:'Download exact PDF'}).click();const download=await downloadPromise;assert.equal(download.suggestedFilename(),original.number+'.pdf');await download.saveAs(join(dir,'issued-copy.pdf'))
  await form('invoice.send').locator('[name="consentEvidence"]').fill('Customer explicitly requested this invoice email at the counter');await form('invoice.send').locator('[name="consent"]').check();await form('invoice.send').getByRole('button',{name:'Email exact invoice copy'}).click();await p.waitForLoadState('domcontentloaded');assert.match(await p.locator('main').innerText(),/Handed to the mail provider; delivery is not confirmed/);await shot('invoice-04-provider-outcome');assert.equal(await form('invoice.send').count(),0)
  await form('invoice.issue').locator('[name="reference"]').fill('synthetic-mallet-311');await form('invoice.issue').locator('[name="reason"]').fill('Clarify the warranty copy at customer request');await form('invoice.issue').locator('[name="warrantyTerms"]').fill('12 months on supplied parts; customer must contact the shop for inspection.');await form('invoice.issue').getByRole('button',{name:'Issue exact invoice copy'}).click();await p.waitForLoadState('domcontentloaded');assert.match(await p.locator('main').innerText(),/Corrects M-000001-D001/);await shot('invoice-05-linked-correction')
  assert.deepEqual((await h.state()).records.invoiceDocument.find(d=>d.id===original.id),original);assert.deepEqual(errors,[])
 }finally{await browser?.close();await h.close()}
}

export async function taxCustodyBrowser(){
 const h=await installation({network:true,assets:true,secureNetwork:true,localhost:true});let browser
 try{
  const setup=await localHttps(h.origin+'/setup',{method:'POST',headers:{Origin:h.origin,Cookie:h.owner,'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=yes&ratePercent=7.5&partsTaxable=yes'});assert.equal(setup.status,303)
  const {account}=await taxAccountFixture(h),{invoice}=await mixedDocumentInvoice(h)
  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']});const context=await browser.newContext({ignoreHTTPSErrors:true});await context.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const p=await context.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));const dir=process.env.MALLET_C30_PROOF_DIR??'.cache/tax-custody-browser';await mkdir(dir,{recursive:true})
  const shot=async name=>{for(const width of [1440,390]){await p.setViewportSize({width,height:1000});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' fits '+width);assert.equal(await p.locator('button,a').evaluateAll(nodes=>nodes.filter(n=>n.querySelector('svg')&&!n.textContent.trim()&&!n.getAttribute('data-tooltip')).length),0);await p.screenshot({path:join(dir,name+'-'+width+'.png'),fullPage:true})}}
  const form=c=>p.locator(`form:has(input[name="command"][value="${c}"])`)
  await p.goto(h.origin+'/app/tax');await shot('tax-01-settings');await p.getByRole('link',{name:'Owner certificate custody and invoice tax report'}).click();await p.getByText(account.name,{exact:true}).click();await shot('tax-02-custody')
  for(const [name,value]of Object.entries({reference:'synthetic-mallet-330',jurisdiction:'California shop district',validFrom:'2000-01-01',expiresOn:'2001-01-01',certificate:'Synthetic fleet certificate, retained exactly as supplied.',evidence:'Owner reviewed the supplied certificate'}))await form('tax.certificate').locator('[name="'+name+'"]').fill(value)
  await form('tax.certificate').getByRole('button',{name:'Retain certificate'}).click();await p.waitForLoadState('domcontentloaded');assert.match(await p.locator('main').innerText(),/expired/);assert.match(await p.locator('main').innerText(),/exemption not applied/);await shot('tax-03-expired-certificate')
  await form('tax.assignJurisdiction').locator('[name="jurisdiction"]').fill('California shop district');await form('tax.assignJurisdiction').locator('[name="evidence"]').fill('Owner checked the invoice location and retained supporting evidence');await form('tax.assignJurisdiction').getByRole('button',{name:'Assign invoice jurisdiction'}).click();await p.waitForLoadState('domcontentloaded');assert.match(await p.locator('main').innerText(),/net invoice tax \$3.98/);assert.equal(await form('tax.assignJurisdiction').count(),0);await shot('tax-04-declared-jurisdiction')
  assert.match(await p.locator('main').innerText(),/net collected tax \$0.19/);await shot('tax-collected-partial')
  await h.command('payment.record',{invoiceId:invoice.id,version:invoice.version,method:'check',amountCents:100,reference:'synthetic-mallet-browser-check',evidence:'Owner retained an uncleared check'})
  await p.reload();assert.match(await p.locator('main').innerText(),/Excluded check tender/);assert.match(await p.locator('main').innerText(),/net collected tax \$0.19/);await shot('tax-collected-check-review')
  const {q}=await taxDraftFixture(h,account,'browser')
  await p.goto(h.origin+'/app/tax/custody')
  for(const [name,value]of Object.entries({name:'Capped browser supplies',rateBps:'1000',capUsd:'25',legalBasis:'Owner reviewed the shop rule and customer requested an explicit quote'}))await form('tax.suppliesRule').locator('[name="'+name+'"]').fill(value)
  await form('tax.suppliesRule').locator('[name="basis"]').selectOption('parts and labor')
  await form('tax.suppliesRule').getByRole('button',{name:'Save shop fee rule'}).click();await p.waitForLoadState('domcontentloaded')
  const active=await h.command('tax.certificate',{accountId:account.id,version:account.version,reference:'synthetic-mallet-351',jurisdiction:'Declared fleet district',scope:'parts',validFrom:'2000-01-01',expiresOn:'2099-12-31',certificate:'Synthetic current certificate',evidence:'Owner reviewed supplied certificate'})
  await p.reload()
  const adjustment=form('tax.adjustEstimate').filter({has:p.locator('input[name="estimateId"][value="'+q.id+'"]')})
  await adjustment.locator('[name="certificateId"]').selectOption(active.id)
  await adjustment.locator('[name="feeSource"]').selectOption({label:'Capped browser supplies · parts and labor · 10% · cap $25.00 · not taxable'})
  await adjustment.locator('[name="evidence"]').fill('Customer explicitly accepted the disclosed capped supplies fee')
  await adjustment.locator('[name="consent"]').check()
  const rejected=async(name,message,prepare=async()=>{})=>{
   await p.goto(h.origin+'/app/tax/custody')
   await adjustment.locator('[name="certificateId"]').selectOption(active.id)
   await adjustment.locator('[name="evidence"]').fill('Customer explicitly accepted the reviewed basis')
   await adjustment.locator('[name="consent"]').check();await prepare()
   const before=(await h.state()).records,messages=h.messages.length
   await adjustment.getByRole('button',{name:'Apply reviewed draft adjustment'}).click();await p.waitForLoadState('domcontentloaded')
   assert.match(await p.locator('main').innerText(),message);assert.deepEqual((await h.state()).records,before);assert.equal(h.messages.length,messages);await shot(name)
  }
  await rejected('tax-refused-expired',/outside its recorded inclusive UTC dates/,async()=>{await adjustment.locator('[name="certificateId"]').selectOption((await h.state()).records.taxCertificate.find(c=>c.reference==='synthetic-mallet-330').id)})
  const limited=await h.command('tax.certificate',{accountId:account.id,version:account.version,reference:'synthetic-mallet-353',jurisdiction:'Declared fleet district',scope:'fees',validFrom:'2000-01-01',expiresOn:'2099-12-31',certificate:'Synthetic fee-only certificate',evidence:'Owner retained the limited scope'})
  await rejected('tax-refused-scope',/scope covers no line/,async()=>{await adjustment.locator('[name="certificateId"]').selectOption(limited.id)})
  await rejected('tax-refused-consent',/Record explicit customer consent/,async()=>{await adjustment.locator('[name="consent"]').uncheck();await adjustment.evaluate(f=>f.noValidate=true)})
  const {account:changedAccount}=await taxAccountFixture(h)
  let changedAsset
  const taxJob=(await h.state()).records.job.find(j=>j.id===q.jobId)
  changedAsset=(await h.state()).records.asset.find(a=>a.id===taxJob.assetId)
  changedAsset=await h.command('customer.linkAsset',{assetId:changedAsset.id,version:changedAsset.version,customerId:changedAccount.id,customerVersion:changedAccount.version,reason:'Owner recorded a changed billing account'})
  await rejected('tax-refused-account',/unchanged billing account/)
  await h.command('customer.linkAsset',{assetId:changedAsset.id,version:changedAsset.version,customerId:account.id,customerVersion:account.version,reason:'Owner restored the original account before fresh review'})
  await p.goto(h.origin+'/app/tax/custody')
  await adjustment.locator('[name="certificateId"]').selectOption(active.id)
  await adjustment.locator('[name="feeSource"]').selectOption({label:'Capped browser supplies · parts and labor · 10% · cap $25.00 · not taxable'})
  await adjustment.locator('[name="evidence"]').fill('Customer explicitly accepted the disclosed capped supplies fee')
  await adjustment.locator('[name="consent"]').check();await shot('tax-05-reviewed-adjustment')
  await adjustment.getByRole('button',{name:'Apply reviewed draft adjustment'}).click();await p.waitForLoadState('domcontentloaded')
  const adjusted=(await h.state()).records.estimate.find(x=>x.id===q.id);assert.equal(adjusted.revisions.at(-1).taxAdjustment.fee.amountCents,2500);assert.equal(adjusted.revisions[0].n,1);assert.equal(adjusted.revisions.at(-1).lines[0].salesTaxCents,0);assert.match(await p.locator('main').innerText(),/Retained draft tax reviews/);await shot('tax-06-applied-adjustment')
  await p.getByRole('link',{name:'Open repair estimate',exact:true}).click();assert.match(await p.locator('main').innerText(),/owner-applied certificate synthetic-mallet-351/);await shot('tax-07-repair-disclosures')
  await p.goto(h.origin+'/app/estimates/'+q.id+'/print');assert.match(await p.locator('main').innerText(),/supplies basis parts and labor/);await shot('tax-08-estimate-disclosures')
  const taxInvoice=await finishTaxInvoice(h,adjusted)
  await p.goto(h.origin+'/app/invoices/'+taxInvoice.id)
  await form('invoice.issue').locator('[name="reference"]').fill('synthetic-mallet-352');await form('invoice.issue').locator('[name="warrantyTerms"]').fill('Shop-reviewed warranty terms');await form('invoice.issue').getByRole('button',{name:'Issue exact invoice copy'}).click();await p.waitForLoadState('domcontentloaded')
  assert.match(await p.locator('main').innerText(),/Owner-applied certificate synthetic-mallet-351/);assert.match(await p.locator('main').innerText(),/Supplies basis parts and labor/);await shot('tax-09-invoice-disclosures')
  await p.getByRole('link',{name:'Print issued copy'}).click();await p.waitForLoadState('domcontentloaded');await shot('tax-10-print-disclosures')
  await p.goto(h.origin+'/app/tax/custody')
  for(const [name,value]of Object.entries({name:'Refused over-cap fixed fee',fixedUsd:'9',rateBps:'0',capUsd:'7',legalBasis:'Owner retained the applicable legal basis'}))await form('tax.suppliesRule').locator('[name="'+name+'"]').fill(value)
  await form('tax.suppliesRule').locator('[name="mode"]').selectOption('fixed')
  const beforeInvalid=(await h.state()).records,mailBefore=h.messages.length
  await form('tax.suppliesRule').getByRole('button',{name:'Save shop fee rule'}).click();await p.waitForLoadState('domcontentloaded')
  assert.match(await p.locator('main').innerText(),/fixed fee must not exceed its saved cap/);assert.deepEqual((await h.state()).records,beforeInvalid);assert.equal(h.messages.length,mailBefore);await shot('tax-refused-fixed-cap')
  for(const category of ['disposal','environmental','surcharge']){
   await p.goto(h.origin+'/app/tax/custody')
   await form('tax.suppliesRule').locator('[name="category"]').selectOption(category)
   if(category==='environmental'){await form('tax.suppliesRule').locator('[name="mode"]').selectOption('fixed');await form('tax.suppliesRule').locator('[name="fixedUsd"]').fill('7')}
   for(const [name,value]of Object.entries({name:category+' browser fee',rateBps:'500',capUsd:'7',legalBasis:'Owner reviewed the applicable rule; explicit customer review required'}))await form('tax.suppliesRule').locator('[name="'+name+'"]').fill(value)
   await form('tax.suppliesRule').getByRole('button',{name:'Save shop fee rule'}).click();await p.waitForLoadState('domcontentloaded')
   assert.ok((await h.state()).records.taxFeeRule.some(r=>r.category===category&&r.capCents===700));await shot('tax-'+category+'-rule')
   const draft=await taxDraftFixture(h,account,'browser-'+category)
   await p.reload()
   const feeForm=form('tax.adjustEstimate').filter({has:p.locator('input[name="estimateId"][value="'+draft.q.id+'"]')})
   await feeForm.locator('[name="feeSource"]').selectOption({label:category+' browser fee · parts · '+(category==='environmental'?'fixed $7.00':'5%')+' · cap $7.00 · not taxable'})
   await feeForm.locator('[name="evidence"]').fill('Customer explicitly accepted the '+category+' fee and cap')
   await feeForm.locator('[name="consent"]').check();await shot('tax-'+category+'-review')
   await feeForm.getByRole('button',{name:'Apply reviewed draft adjustment'}).click();await p.waitForLoadState('domcontentloaded')
   const reviewed=(await h.state()).records.estimate.find(x=>x.id===draft.q.id)
   assert.equal(reviewed.revisions.at(-1).taxAdjustment.fee.amountCents,700)
   await p.goto(h.origin+'/app/jobs/'+draft.q.jobId);await shot('tax-'+category+'-repair')
   const billed=await finishTaxInvoice(h,reviewed)
   await p.goto(h.origin+'/app/invoices/'+billed.id)
   await form('invoice.issue').locator('[name="reference"]').fill('synthetic-mallet-browser-'+category);await form('invoice.issue').locator('[name="warrantyTerms"]').fill('Reviewed warranty terms')
   await form('invoice.issue').getByRole('button',{name:'Issue exact invoice copy'}).click();await p.waitForLoadState('domcontentloaded')
   assert.match(await p.locator('main').innerText(),new RegExp(category+' fee basis'));await shot('tax-'+category+'-issued')
   await p.getByRole('link',{name:'Print issued copy'}).click();await p.waitForLoadState('domcontentloaded');await shot('tax-'+category+'-print')
  }
  await p.goto(h.origin+'/app/tax/custody')
  for(const [name,value]of Object.entries({name:'Reviewed fleet discount',rateBps:'1000',legalBasis:'Owner retained the agreed fleet parts discount'}))await form('tax.discountRule').locator('[name="'+name+'"]').fill(value)
  await form('tax.discountRule').getByRole('button',{name:'Save discount rule'}).click();await p.waitForLoadState('domcontentloaded');await shot('tax-discount-rule')
  const discountDraft=await taxDraftFixture(h,account,'browser-discount');await p.reload()
  const discountForm=form('tax.adjustEstimate').filter({has:p.locator('input[name="estimateId"][value="'+discountDraft.q.id+'"]')})
  await discountForm.locator('[name="discountSource"]').selectOption({label:'Reviewed fleet discount · parts · 10%'})
  await discountForm.locator('[name="feeSource"]').selectOption({label:'disposal browser fee · parts · 5% · cap $7.00 · not taxable'})
  await discountForm.locator('[name="evidence"]').fill('Customer accepted the exact parts discount and capped disposal fee')
  await discountForm.locator('[name="consent"]').check();assert.match(await discountForm.innerText(),/With Reviewed fleet discount: disposal browser fee/);await shot('tax-discount-review')
  await discountForm.getByRole('button',{name:'Apply reviewed draft adjustment'}).click();await p.waitForLoadState('domcontentloaded')
  const discountEstimate=(await h.state()).records.estimate.find(x=>x.id===discountDraft.q.id);assert.equal(discountEstimate.revisions.at(-1).taxAdjustment.discount.amountCents,1800)
  const discountInvoice=await finishTaxInvoice(h,discountEstimate)
  await p.goto(h.origin+'/app/invoices/'+discountInvoice.id)
  await form('invoice.issue').locator('[name="reference"]').fill('synthetic-mallet-browser-discount');await form('invoice.issue').locator('[name="warrantyTerms"]').fill('Reviewed warranty terms')
  await form('invoice.issue').getByRole('button',{name:'Issue exact invoice copy'}).click();await p.waitForLoadState('domcontentloaded');assert.match(await p.locator('main').innerText(),/Discount rule Reviewed fleet discount/);await shot('tax-discount-issued')
  await p.getByRole('link',{name:'Print issued copy'}).click();await p.waitForLoadState('domcontentloaded');await shot('tax-discount-print')
  await p.goto(h.origin+'/app/tax/custody')
  await p.getByRole('link',{name:invoice.number,exact:true}).click();assert.match(p.url(),new RegExp('/app/jobs/'+invoice.jobId));assert.deepEqual(errors,[])
 }finally{await browser?.close();await h.close()}
}
