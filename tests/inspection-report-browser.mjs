import assert from 'node:assert/strict'
import {mkdir,readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {chromium} from '@playwright/test'
import {archive,assetInput,installation,restore} from './harness.mjs'
import {prepareReport,reportDeliveryEvents,refuseReportBytes} from './support/inspection-report-journey.mjs'
export async function inspectionReportBrowser(){
 const h=await installation({network:true,secureNetwork:true,assets:true});let browser
 try{
  const ready=await prepareReport(h);browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,args:['--use-mock-keychain','--password-store=basic','--no-sandbox']})
  const owner=await browser.newContext({ignoreHTTPSErrors:true}),customer=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:1000}});await owner.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const p=await owner.newPage(),c=await customer.newPage(),dir=process.env.MALLET_REPORT_PROOF_DIR??'.cache/inspection-report-browser';await mkdir(dir,{recursive:true})
  const shot=async(page,name,target=page.locator('main'),mask=[])=>{for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await target.scrollIntoViewIfNeeded();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' fits '+width);await page.screenshot({path:join(dir,name+'-'+width+'.png'),fullPage:false,mask})}}
  await p.goto(h.origin+'/app/jobs/'+ready.job.id);const panel=p.locator('#inspection-reports'),review=panel.locator('form:has(input[value="inspectionReport.review"])')
  await review.locator('[name^="include:"]').check();await review.getByLabel('Advisor-reviewed explanation for Front brake pads',{exact:true}).fill(ready.entry.explanation);await review.locator('[name^="line:"]').first().check();for(const checkbox of await review.locator('[name^="media:"]').all())await checkbox.check();await shot(p,'report-01-advisor-review',panel)
  await review.getByRole('button',{name:'Save reviewed report'}).click();await p.waitForLoadState('domcontentloaded');await shot(p,'report-02-reviewed-snapshot',panel)
  const send=panel.locator('form:has(input[value="inspectionReport.send"])');await send.getByLabel('Customer email',{exact:true}).fill('dana@example.test');await send.getByLabel('Customer permission evidence',{exact:true}).fill('Dana requested this report by email at the counter.');await send.getByRole('checkbox').check();await shot(p,'report-03-explicit-send',send)
  const before=await h.state();await send.getByRole('button',{name:'Email reviewed report'}).click();await p.waitForLoadState('domcontentloaded');assert.match(await p.locator('main').innerText(),/Handed to the mail provider; delivery is not confirmed/);await shot(p,'report-04-honest-provider-handoff',p.locator('main'),[p.getByRole('link',{name:'Open reviewed customer report'})])
  const url=await p.getByRole('link',{name:'Open reviewed customer report'}).getAttribute('href');await c.goto(url);await shot(c,'report-05-phone-report');assert.match(await c.locator('main').innerText(),/Pad thickness: 2.5 mm/);assert.doesNotMatch(await c.locator('main').innerText(),/38\.12|Coil costs us|cedar@example.test/)
  const video=c.locator('video');await video.evaluate(async v=>{await v.play()});await c.waitForFunction(()=>{const v=document.querySelector('video');return v.currentTime>0.15});assert.ok(await video.evaluate(v=>v.videoWidth>0&&!v.error),'Actual shared video plays');await video.evaluate(v=>v.pause());await shot(c,'report-06-video-playback',video)
  assert.ok(await c.locator('img[alt^="Reviewed inspection"]').evaluate(i=>i.complete&&i.naturalWidth>0),'Reviewed shared photo loads')
  await c.getByRole('link',{name:'Open proposed repair: Front brake pads'}).click();await c.waitForLoadState('domcontentloaded');await shot(c,'report-07-exact-proposal');assert.match(await c.locator('main').innerText(),/Brake pads/);assert.doesNotMatch(await c.locator('main').innerText(),/Replace and tune/)
  const after=await h.state();for(const kind of ['estimate','approval','job','inspection'])assert.deepEqual(after.records[kind],before.records[kind],'Customer playback and proposed repair change no '+kind)
  const report=after.records.inspectionReport[0],delivery=after.records.inspectionReportDelivery[0]
  const explicitSend={reportId:report.id,to:'dana@example.test',consentEvidence:'Dana requested this report by email at the counter.',consent:true}
  await reportDeliveryEvents(h,delivery,explicitSend)
  await p.goto(h.origin+'/app/jobs/'+ready.job.id);await shot(p,'report-08-delivery-and-views',panel);assert.match(await panel.innerText(),/1 report views; views never authorize work/);assert.match(await panel.innerText(),/Last viewed/);assert.ok(Number.isFinite(Date.parse(after.records.diagnosisLinkView[0].at)),'The shown view retains its timestamp')
  await shot(p,'report-10-provider-delivered',panel.locator('p').filter({hasText:'Provider confirmed delivery'}));await shot(p,'report-11-provider-bounced',panel.locator('p').filter({hasText:'Email bounced'}))
  await c.goto(url)
  await c.getByRole('link',{name:'Ask a question or read replies'}).click()
  const thread=c.locator('#inspection-questions'),queue=p.locator('#inspection-questions')
  await thread.getByLabel('Your question').fill('What is the price?')
  await thread.getByRole('button',{name:'Send question'}).click()
  assert.match(await thread.innerText(),/Waiting for your advisor to reply/)
  await p.reload()
  await queue.getByRole('button',{name:'Approve and publish draft'}).click()
  await c.reload()
  assert.match(await thread.innerText(),/Mallet draft approved by your advisor[\s\S]+line total \$43\.00/)
  await thread.getByRole('link',{name:'Shared estimate revision 1 · Front brake pads'}).click()
  assert.match(await c.locator('main').innerText(),/Exact estimate revision 1/)
  const mediaGrant=await h.request(new URL(url).pathname+'/media/'+ready.sharedVideo.id,{as:''});assert.equal(mediaGrant.status,303);const issuedBytes=mediaGrant.headers.get('location')
  await panel.locator('form:has(input[name="linkId"][value="'+delivery.linkId+'"])').getByRole('button',{name:'Revoke report link'}).click();await p.waitForLoadState('domcontentloaded');assert.equal((await c.goto(url)).status(),404);await shot(c,'report-09-revoked')
  await refuseReportBytes(h,issuedBytes,[await readFile('tests/fixtures/dvi/front-brake.png'),await readFile('tests/fixtures/dvi/synthetic-inspection.webm')],[ready.photo.id,ready.originalVideo.id,ready.sharedVideo.sha256,ready.asset.customerName],'browser-revoked issued media URL')
  const revoked=await h.state();for(const kind of ['estimate','approval','job','inspection'])assert.deepEqual(revoked.records[kind],before.records[kind],'Revocation and denied byte replay change no '+kind)
 }finally{await browser?.close();await h.close()}
}

export async function inspectionDecisionBrowser(){
 const h=await installation({network:true,secureNetwork:true,assets:true});let browser
 try{
  const ready=await prepareReport(h,undefined,{includeFilter:true})
  const otherAsset=await h.command('asset.create',{...assetInput('inspection-decision-2'),customerEmail:'other-customer@example.test'})
  const pending=await prepareReport(h,{asset:otherAsset,startAt:'2026-10-27T09:00:00Z',endAt:'2026-10-27T10:00:00Z'},{includeFilter:true})
  const partial=await h.command('inspectionReport.review',ready.input)
  await h.command('inspectionReport.send',{reportId:partial.id,operationId:randomUUID(),to:ready.asset.customerEmail,consent:true,consentEvidence:'Requested at the shop.',collectDecision:true},{status:409})
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,args:['--no-sandbox']})
  const advisor=await browser.newContext({ignoreHTTPSErrors:true}),customer=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844},hasTouch:true,isMobile:true})
  await advisor.addCookies(h.owner.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const owner=await advisor.newPage(),phone=await customer.newPage()
  const openJob=ready=>owner.goto(h.origin+'/app/jobs/'+ready.job.id)
  const panel=owner.locator('#inspection-reports')
  async function review(ready){
   await openJob(ready)
   const form=panel.locator('form:has(input[value="inspectionReport.review"])')
   await form.locator('[name^="include:"]').check()
   await form.getByLabel('Advisor-reviewed explanation for Front brake pads').fill('The front pads measured 2.5 mm. We also included a cabin air filter replacement in the estimate.')
   for(const line of await form.locator('[name^="line:"]').all())await line.check()
   await form.getByLabel(/front-brake|Front brake pads.*shared/).check()
   await form.getByRole('button',{name:'Save reviewed report'}).click()
  }
  async function email(ready,days=7){
   await openJob(ready)
   const form=panel.locator('form:has(input[name="collectDecision"])')
   await form.getByLabel('Customer email',{exact:true}).fill(ready.asset.customerEmail)
   await form.getByLabel('Customer permission evidence').fill('Requested inspection and signing by email at the shop.')
   await form.getByLabel('Link lifetime in days').fill(String(days))
   await form.getByLabel(/I verified the recipient/).check()
   await form.getByLabel(/Let the customer approve or decline/).check()
   const mailCount=h.messages.length
   await form.getByRole('button',{name:'Email reviewed report'}).click()
   const url=await owner.getByRole('link',{name:'Open reviewed customer report'}).getAttribute('href')
   assert.equal(h.messages.length,mailCount+1)
   const mail=h.messages.at(-1)
   assert.deepEqual(mail.to,[ready.asset.customerEmail])
   assert.ok(mail.text.includes(url)&&mail.text.includes('sign your line-by-line choices'),'One report email carries the signing route')
   const state=await h.state()
   const reportLinks=state.records.diagnosisLink.filter(link=>link.jobId===ready.job.id&&link.reportId)
   const reportLink=reportLinks.find(link=>Date.parse(link.expiresAt)-Date.parse(link.createdAt)===days*86_400_000&&mail.text.includes(`Link expires ${link.expiresAt}.`))
   assert.ok(reportLink)
   const signingExpiry=new Date(Date.parse(reportLink.createdAt)+Math.min(days,7)*86_400_000).toISOString()
   assert.ok(mail.text.includes(`sign your line-by-line choices from the report until ${signingExpiry}`),'The email states the signing deadline separately from the evidence deadline')
   return url
  }
  async function fillDecision(){
   await phone.getByRole('link',{name:'Review estimate and sign decisions'}).click()
   assert.ok(await phone.evaluate(()=>innerWidth===390&&document.documentElement.scrollWidth<=innerWidth),'Signing fits the phone viewport')
   assert.match(await phone.locator('main').innerText(),/Estimate revision 1[\s\S]*Brake pads[\s\S]*\$43\.00[\s\S]*Cabin air filter/)
   await phone.getByLabel('Your choice for Brake pads').selectOption('approve')
   await phone.getByLabel('Your choice for Cabin air filter').selectOption('decline')
   await phone.getByLabel('Your full name').fill('Dana Brooks')
   await phone.getByRole('checkbox').check()
  }
  async function submit(status){
   const submitted=phone.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/decision'))
   await phone.getByRole('button',{name:'Sign and submit decision'}).click()
   assert.equal((await submitted).status(),status)
  }
  await review(ready)
  const reports=(await h.state()).records.inspectionReport
  const reviewed=reports.find(report=>report.jobId===ready.job.id&&report.id!==partial.id)
  await h.command('inspectionReport.send',{reportId:reviewed.id,operationId:randomUUID(),to:'unrelated@example.test',consent:true,consentEvidence:'Requested at the shop.',collectDecision:true},{status:422})
  const readOnly=await h.command('diagnosisLink.create',{jobId:ready.job.id,reportId:reviewed.id})
  assert.equal((await h.request(new URL(readOnly.url).pathname+'/decision',{as:'',method:'POST'})).status,404)
  const url=await email(ready,14)
  assert.equal((await h.request(new URL(url).pathname+'/decision',{as:'',method:'POST',headers:{origin:'https://another-shop.example.test'}})).status,403)
  await phone.goto(url)
  assert.match(await phone.locator('main').innerText(),/Pad thickness: 2.5 mm/)
  assert.ok(await phone.locator('img[alt^="Reviewed inspection"]').evaluate(img=>img.complete&&img.naturalWidth>0),'The reviewed photo loads on the phone')
  await phone.getByRole('link',{name:'Open proposed repair: Front brake pads'}).click()
  await fillDecision()
  const before=await h.state()
  assert.equal(before.records.estimate.find(q=>q.id===ready.quote.id).authorisation,null)
  await submit(200)
  const customerReceipt=await phone.locator('main').innerText()
  assert.match(customerReceipt,/Signed by Dana Brooks[\s\S]*Approved\s+Brake pads[\s\S]*Declined\s+Cabin air filter/)
  assert.ok(!customerReceipt.includes(ready.asset.customerEmail),'The public receipt preserves the report’s contact privacy')
  await openJob(ready)
  const approvalPanel=owner.locator('#approval-links')
  assert.match(await approvalPanel.innerText(),/Signed by Dana Brooks/)
  const receiptPath=await approvalPanel.getByRole('link',{name:'Signed receipt'}).getAttribute('href')
  const receipt=await h.api(receiptPath)
  const [brakes,filter]=ready.quote.revisions[0].lines
  assert.equal(receipt.receipt.revision,1)
  assert.equal(receipt.receipt.email,ready.asset.customerEmail)
  assert.deepEqual(receipt.receipt.approved.map(line=>line.lineId),[brakes.id])
  assert.deepEqual(receipt.receipt.declined.map(line=>line.lineId),[filter.id])
  assert.deepEqual((await h.state()).records.estimate.find(q=>q.id===ready.quote.id).authorisation.lineIds,[brakes.id])

  await review(pending)
  await phone.goto(await email(pending))
  await fillDecision()
  await openJob(pending)
  await panel.getByRole('button',{name:'Revoke report link'}).click()
  await submit(404)

  const oldRecipientUrl=await email(pending)
  await phone.goto(oldRecipientUrl)
  await fillDecision()
  const asset=(await h.state()).records.asset.find(row=>row.id===pending.asset.id)
  const changed=await h.command('asset.update',{...asset,assetId:asset.id,customerEmail:'corrected-customer@example.test'})
  const decisionPath=new URL(oldRecipientUrl).pathname+'/decision'
  assert.equal((await h.request(decisionPath,{as:''})).status,404)
  await h.command('asset.update',{...changed,assetId:asset.id,customerEmail:asset.customerEmail})
  await submit(404)

  const revisedUrl=await email(pending)
  await phone.goto(revisedUrl)
  await fillDecision()
  const quote=(await h.state()).records.estimate.find(q=>q.id===pending.quote.id)
  await h.command('estimate.revise',{estimateId:quote.id,version:quote.version,revision:1,lines:[{kind:'part',description:'Updated brake pads',quantity:2,unitCents:5500}]})
  await submit(404)
  await phone.goto(revisedUrl)
  assert.match(await phone.locator('main').innerText(),/Signing is unavailable/)
  await phone.getByRole('link',{name:'Open proposed repair: Front brake pads'}).click()
  assert.match(await phone.locator('main').innerText(),/Historical proposal/)
  const after=await h.state()
  assert.equal(after.records.estimate.find(q=>q.id===pending.quote.id).authorisation,null)
  assert.ok(after.records.approvalLink.filter(link=>link.jobId===pending.job.id).every(link=>!link.decision))
  const backup=await archive(h),fresh=await installation({bindings:{OWNER_EMAIL:'replacement-owner@example.test'}})
  try{
   await restore(fresh,backup)
   assert.deepEqual(await fresh.api(receiptPath),receipt,'The signed repair-order receipt survives recovery')
   const recovered=await fresh.state()
   for(const kind of ['approvalLink','diagnosisLink','inspectionReport','inspectionReportDelivery','asset'])assert.deepEqual(recovered.records[kind],after.records[kind],`${kind} survives recovery field for field`)
   assert.equal((await fresh.request(new URL(url).pathname+'/decision',{as:'',method:'POST'})).status,404)
  }finally{await fresh.close()}
  const signedLink=after.records.approvalLink.find(link=>link.decision)
  await h.setClock(signedLink.expiresAt)
  assert.equal((await h.request(new URL(url).pathname,{as:''})).status,200,'Reviewed evidence remains available at the signing deadline')
  assert.equal((await h.request(new URL(url).pathname+'/decision',{as:''})).status,404,'Signing access ends at the seven-day deadline')
 }finally{await browser?.close();await h.close()}
}
