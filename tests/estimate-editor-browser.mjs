import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {chromium,expect} from '@playwright/test'
import {installation,booking,archive,restore} from './harness.mjs'
import {publicDoor} from './support/portable-repair.mjs'
import {qualityReady} from './support/quality-ready.mjs'

export async function estimateEditorBrowser(){
 const h=await installation({entry:'tests/dev-worker.ts',network:true,assets:true,bindings:{AUTH_LOCAL:'true',RER_DEV_KEY:randomBytes(32).toString('base64url')}})
 let browser
 try{
  const setup=await fetch(h.origin+'/setup',{method:'POST',redirect:'manual',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes&ratePercent=7.5&partsTaxable=yes'})
  assert.equal(setup.status,303)
  const asset=await h.command('asset.create',{customerName:'Dana Brooks',customerEmail:'dana@example.test',label:'2019 Honda CR-V',identifier:'BRAKES-001'})
  const {job}=await booking(h,{asset})
  const advisor=await publicDoor(h.origin,h.owner).person('brake-advisor@example.test','admin')
  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  const context=await browser.newContext({viewport:{width:390,height:1000},locale:'en-US'})
  await context.addCookies(advisor.cookie.split('; ').map(pair=>({name:pair.slice(0,pair.indexOf('=')),value:pair.slice(pair.indexOf('=')+1),url:h.origin})))
  const page=await context.newPage(),errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const card=name=>page.locator('section.card').filter({has:page.getByRole('heading',{name,exact:true})})
  const form=(command,within=page)=>within.locator(`form:has(input[name="command"][value="${command}"])`)
  const lines=(editor,kind)=>editor.getByRole('group',{name:kind,exact:true})
  const action=async(target,name)=>{await target.getByRole('button',{name,exact:true}).click();await page.waitForLoadState('domcontentloaded')}
  const fill=async(row,values)=>{
   for(const [name,value] of Object.entries(values))await row.getByLabel(name,{exact:true}).fill(value)
  }
  const rootCard=card('Estimate & customer authorization')
  await page.goto(h.origin+'/app/jobs/'+job.id)
  const prepare=form('estimate.prepare',rootCard)
  await fill(lines(prepare,'Part'),{'Part description':'Front brake pads','Part quantity':'2','Part unit price (before tax)':'49.99','Part unit cost (USD)':'25','Discount per part unit (USD)':'1.11'})
  await fill(lines(prepare,'Labor'),{'Labor description':'Replace pads','Labor hours':'1.375','Labor rate (per hour, before tax)':'120.50'})
  await action(prepare,'Add part')
  await expect(lines(prepare,'Part').last().getByLabel('Part description')).toBeFocused()
  await fill(lines(prepare,'Part').last(),{'Part description':'Front rotors','Part quantity':'2','Part unit price (before tax)':'89.25'})
  await action(prepare,'Add labor')
  await fill(lines(prepare,'Labor').last(),{'Labor description':'Resurface rotors','Labor rate (per hour, before tax)':'80'})
  await prepare.getByLabel('Notes',{exact:true}).fill('Front brake quote')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Estimate line controls fit at 390 px')
  await action(prepare,'Prepare estimate')

  const read=()=>h.state().then(state=>state.records)
  const before=(await read()).estimate[0]
  assert.equal(before.revisions[0].preparedBy.id,advisor.id)
  assert.deepEqual(before.revisions[0].lines.map(line=>line.kind),['part','labor','part','labor'])
  await rootCard.getByText('Prepare a revised estimate',{exact:true}).click()
  const revise=form('estimate.revise',rootCard)
  await expect(revise.locator('textarea[name=notes]')).toHaveValue('Front brake quote')
  await expect(lines(revise,'Part').first().getByLabel('Part unit cost (USD)')).toHaveValue('25')
  await expect(lines(revise,'Part').last().getByLabel('Part description')).toHaveValue('Front rotors')
  await fill(lines(revise,'Part').first(),{'Part unit price (before tax)':'51.37'})
  await action(lines(revise,'Labor').last(),'Remove line')
  await action(revise,'Add labor')
  await fill(lines(revise,'Labor').last(),{'Labor description':'Install rotors','Labor hours':'0.5','Labor rate (per hour, before tax)':'121'})
  await action(revise,'Prepare new revision')

  const decide=async(quote,approved)=>{
   await action(quote,'Approve estimate')
   await action(quote,'Record estimate shared')
   for(const label of approved)await quote.getByRole('checkbox',{name:label}).check()
   await quote.getByLabel('Authorization evidence / reference').fill('Dana selected these items on the printed quote.')
   await action(quote,'Record customer authorization')
  }
  await decide(rootCard,[/Front brake pads/,/Replace pads/])
  const root=(await read()).estimate.find(quote=>quote.id===before.id)
  assert.deepEqual(root.revisions[0],before.revisions[0])
  assert.equal(root.authorisation.revision,2)
  const [pads,labor,rotors,installationLabor]=root.revisions[1].lines
  assert.deepEqual([pads.id,labor.id,rotors.id],before.revisions[0].lines.slice(0,3).map(line=>line.id))
  assert.equal(installationLabor.description,'Install rotors')
  assert.equal(installationLabor.unitCents,12100)
  assert.deepEqual(root.authorisation.lineIds,[pads.id,labor.id])
  assert.ok(!root.revisions[1].lines.some(line=>line.description==='Resurface rotors'))

  const add=card('Additional scope on this repair')
  await add.getByText('Prepare an incremental supplement',{exact:true}).click()
  const supplement=form('estimate.prepare',add).first()
  await supplement.getByLabel('Why this supplement is needed').fill('Brake service disposal options')
  await action(supplement,'Add fee')
  await action(lines(supplement,'Part'),'Remove line')
  await action(lines(supplement,'Labor'),'Remove line')
  await fill(lines(supplement,'Fee'),{'Fee description':'Brake disposal','Fee quantity':'2','Fee before tax (USD)':'3.33'})
  await lines(supplement,'Fee').getByLabel('Fee tax treatment').selectOption('yes')
  await action(supplement,'Add fee')
  await fill(lines(supplement,'Fee').last(),{'Fee description':'Optional materials handling','Fee before tax (USD)':'2.50'})
  await action(supplement,'Prepare supplement')
  const supplementalDraft=(await read()).estimate.find(quote=>quote.supplementOf===before.id)
  assert.deepEqual(supplementalDraft.revisions[0].lines.map(line=>line.kind),['fee','fee'])
  const supplementCard=card(`Supplement ${supplementalDraft.sequence} · incremental scope`)
  await supplementCard.getByText('Prepare a revised estimate',{exact:true}).click()
  const supplementRevision=form('estimate.revise',supplementCard)
  await expect(lines(supplementRevision,'Fee').first().getByLabel('Fee tax treatment')).toHaveValue('yes')
  await action(lines(supplementRevision,'Fee').last(),'Remove line')
  await action(supplementRevision,'Prepare new revision')
  await decide(supplementCard,[/Brake disposal/])
  const extra=(await read()).estimate.find(quote=>quote.supplementOf===before.id)
  const [fee]=extra.revisions[1].lines
  assert.equal(extra.revisions[0].lines.length,2)
  assert.deepEqual(extra.authorisation.lineIds,[fee.id])

  const work=form('work.record')
  await expect(work.first().getByLabel('Authorized item').locator('option')).toHaveCount(2)
  await expect(work.first().getByLabel('Authorized item').locator('option',{hasText:/rotors/i})).toHaveCount(0)
  const latestJob=()=>read().then(records=>records.job.find(repair=>repair.id===job.id))
  const denied=await h.command('work.record',{jobId:job.id,version:(await latestJob()).version,estimateId:root.id,revision:2,lineId:rotors.id,quantity:1},{status:409})
  assert.equal(denied.error,'NOT_AUTHORISED')
  for(const [workForm,line] of [[work.first(),pads],[work.first(),labor],[work.last(),fee]]){
   await workForm.getByLabel('Authorized item').selectOption(line.id)
   await workForm.getByLabel('Quantity used / hours worked').fill(String(line.quantity))
   await action(workForm,'Record parts or labor')
  }
  await qualityReady(h,await latestJob(),{reviewer:advisor})
  await action(form('job.complete'),'Complete repair')
  await action(form('invoice.prepare'),'Prepare invoice')
  const invoice=(await read()).invoice.find(bill=>bill.jobId===job.id)
  assert.deepEqual(invoice.lines.map(line=>[line.description,line.sourceEstimateId,line.sourceRevision,line.quantityMilli,line.unitCents,line.unitDiscountCents??0,line.subtotalCents,line.salesTaxCents,line.totalCents]),[
   ['Front brake pads',root.id,2,2000,5137,111,10052,754,10806],
   ['Replace pads',root.id,2,1375,12050,0,16569,0,16569],
   ['Brake disposal',extra.id,2,2000,333,0,666,50,716],
  ])
  assert.deepEqual(invoice.totals,{currency:'USD',subtotalCents:27287,salesTaxCents:804,totalCents:28091})
  const bill=card('Handover invoice')
  await expect(bill).toContainText('$280.91')
  await expect(bill).not.toContainText(/rotors|optional materials/i)
  assert.deepEqual(errors,[])

  const saved=await archive(h),fresh=await installation({bindings:{OWNER_EMAIL:'brake-review-recovery@example.test'}})
  try{
   await restore(fresh,saved)
   const recovered=(await fresh.state()).records
   assert.deepEqual(recovered.estimate.find(quote=>quote.id===root.id),root)
   assert.deepEqual(recovered.estimate.find(quote=>quote.id===extra.id),extra)
   assert.deepEqual(recovered.invoice.find(bill=>bill.id===invoice.id),invoice)
   await fresh.state({as:advisor.cookie,status:401})
  }finally{await fresh.close()}
 }finally{await browser?.close();await h.close()}
}
