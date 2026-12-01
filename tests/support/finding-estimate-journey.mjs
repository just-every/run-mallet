import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {assetInput,booking} from '../harness.mjs'
import {inspectionPhoto} from './inspection-photo.mjs'

export async function seedFindingEstimate(h,job,technician) {
 const matrix=async(kind,markupBps)=>h.command('pricing.save',{
  version:0,kind,name:kind==='part'?'Brake parts matrix':'Brake labor matrix',reason:'Shop cost pricing',
  bands:[{fromCents:0,toCents:null,markupBps}],minimumCents:0,roundingCents:100,
 })
 const parts=await matrix('part',5000),labor=await matrix('labor',10000)
 const recipe=async(name,description,partCost,hours,operation)=>h.command('inspectionJob.save',{
  version:0,name,reason:'Shop brake package',
  lines:[
   {kind:'part',description,quantity:1,unitCents:0,costCents:partCost,matrixId:parts.id},
   {kind:'labor',description:'Labor for '+name,quantity:hours,unitCents:0,costCents:5000,matrixId:labor.id,laborOperation:operation},
  ],
 })
 const pads=await recipe('Pad service','Front pad set',4000,1.5,'Front wheel access')
 const fluid=await recipe('Fluid service','Brake fluid',1000,.5,'front  wheel access')
 const labels=['Front pad thickness','Brake fluid moisture','Rotor wear']
 const template=await h.command('inspectionTemplate.save',{
  version:0,name:'Brake inspection',vehicle:'Passenger vehicles',service:'Brakes',reason:'Standard shop checks',
  items:[
   {id:'pads',label:labels[0],measurement:{name:'Pad thickness',unit:'mm'},recipe:{id:pads.id,revision:1}},
   {id:'fluid',label:labels[1],measurement:{name:'Moisture',unit:'%'},recipe:{id:fluid.id,revision:1}},
   {id:'rotor',label:labels[2],measurement:{name:'Rotor thickness',unit:'mm'}},
  ],
 })
 const jobInput={jobId:job.id,version:job.version}
 let inspection=await h.command('inspection.assign',{
  ...jobInput,templateId:template.id,templateVersion:template.version,templateRevision:1,technicianId:technician.id,reason:'Inspect brakes',
 })
 const observations=[
  {itemId:'pads',outcome:'red',measurementValue:2,measurementUnit:'mm'},
  {itemId:'fluid',outcome:'yellow',measurementValue:3.5,measurementUnit:'%'},
  {itemId:'rotor',outcome:'yellow',measurementValue:19,measurementUnit:'mm'},
 ]
 const photos=[]
 const record=async (observation,photo)=> {
  inspection=await h.command('inspection.record',{
   ...jobInput,...observation,inspectionId:inspection.id,inspectionVersion:inspection.version,photoUploadId:photo.id,reason:'Measured during brake inspection',
  },{as:technician.cookie})
  return inspection.results.at(-1)
 }
 for(const [i,observation] of observations.entries()){
  const photo=await inspectionPhoto(h,job.id,technician.cookie,labels[i])
  photos.push(photo)
  await record(observation,photo)
 }
 const earlierPad=inspection.results[0]
 const currentPad=await record({...observations[0],measurementValue:2.5},photos[0])
 const current=[currentPad,inspection.results[1],inspection.results[2]]
 const findings=current.map((result,i)=>({
  inspectionId:inspection.id,inspectionVersion:inspection.version,resultId:result.id,
  ...(i===0?{recipeVersion:pads.version}:i===1?{recipeVersion:fluid.version}:{}),
 }))
 return {jobInput,findings,current,earlierPad,photos,template,parts,labor,labels}
}

function verifyDraft(quote,fixture,preparedRole) {
 const [rev]=quote.revisions,source=rev.inspectionSource
 assert.equal(quote.status,'draft')
 assert.equal(quote.authorisation,null)
 assert.deepEqual(quote.sent,[])
 assert.equal(rev.approval,null)
 assert.equal(rev.preparedBy.role,preparedRole)
 assert.deepEqual(rev.lines.map(line=>[line.description,line.unitCents,line.totalCents]),[
  ['Front pad set',6000,6450],['Labor for Pad service',10000,15000],
  ['Brake fluid',1500,1613],['Labor for Fluid service',10000,5000],
 ])
 assert.deepEqual(rev.totals,{currency:'USD',subtotalCents:27500,salesTaxCents:563,totalCents:28063})
 for(const [index,finding] of source.findings.entries()){
  const result=fixture.current[index]
  assert.equal(finding.result.id,result.id)
  assert.deepEqual(finding.result.measurement,result.measurement)
  assert.deepEqual(finding.result.photo,result.photo)
  assert.equal(finding.result.photo.sha256,fixture.photos[index].sha256)
  assert.deepEqual(finding.template,{id:fixture.template.id,revision:1})
  if(index<2){
   assert.equal(finding.pricedRecipe.id,result.item.recipe.id)
   assert.deepEqual(finding.lineIds,rev.lines.slice(index*2,index*2+2).map(line=>line.id))
   assert.deepEqual(finding.pricing.map(price=>price.matrix.id),[fixture.parts.id,fixture.labor.id])
  }
 }
 assert.deepEqual(source.findings[2].lineIds,[])
 assert.deepEqual(source.unmapped,[{resultId:fixture.current[2].id,label:'Rotor wear'}])
 assert.deepEqual(source.overlappingLabor,[{label:'Front wheel access',lineIds:[rev.lines[1].id,rev.lines[3].id]}])
}

async function submitPageForm(h,job,advisor,fixture){
 const page=await h.request('/app/jobs/'+job.id,{as:advisor.cookie})
 assert.equal(page.status,200)
 const html=await page.text()
 const form=[...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(match=>match[0]).find(value=>value.includes('value="inspection.estimateFindings"'))
 assert.ok(form?.includes('Prepare estimate from selected findings'))
 assert.ok(form.includes('Rotor wear')&&form.includes('Unmapped'))
 const inputs=new URLSearchParams()
 for(const [,name,value] of form.matchAll(/<input type="(?:checkbox|hidden)" name="([^"]+)" value="([^"]*)">/g)){
  inputs.append(name,value.replaceAll('&quot;','"').replaceAll('&amp;','&'))
 }
 const selected=inputs.getAll('inspectionFinding').map(value=>JSON.parse(value))
 assert.deepEqual(new Set(selected.map(row=>row.resultId)),new Set(fixture.findings.map(row=>row.resultId)))
 const response=await h.mf.dispatchFetch(h.origin+'/app/actions',{
  method:'POST',redirect:'manual',headers:{origin:h.origin,cookie:advisor.cookie,'content-type':'application/x-www-form-urlencoded'},body:inputs.toString(),
 })
 assert.equal(response.status,303,await response.text())
 return (await h.state()).records.estimate.find(row=>row.jobId===job.id)
}

function unchangedExceptDraft(before,after,jobId){
 const unchanged=records=>Object.fromEntries(Object.entries(records).filter(([kind])=>!['estimate','job','event','stageEvent','audit'].includes(kind)))
 assert.deepEqual(unchanged(after),unchanged(before),'Approval, purchasing, messages, and inspection records are unchanged')
 const prior=before.job.find(row=>row.id===jobId),next=after.job.find(row=>row.id===jobId)
 assert.deepEqual({...next,version:prior.version,estimateId:prior.estimateId},prior,'Preparing grants no work or dispatch authority')
}

export async function findingEstimateJourney(h) {
 const setup=await h.mf.dispatchFetch(h.origin+'/setup',{
  method:'POST',redirect:'manual',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes&ratePercent=7.5&partsTaxable=yes',
 })
 assert.equal(setup.status,303)
 await h.command('tax.configure',{ratePercent:7.5,partsTaxable:true,laborTaxable:false})
 const technician=await h.person('finding-estimate-tech@example.test'),advisor=await h.person('finding-estimate-advisor@example.test','admin')
 const {job}=await booking(h,{technicianId:technician.id})
 const fixture=await seedFindingEstimate(h,job,technician)
 const input={...fixture.jobInput,findings:fixture.findings}
 let before=(await h.state()).records
 const stale={...input,findings:[{...fixture.findings[0],resultId:fixture.earlierPad.id},...fixture.findings.slice(1)]}
 const refusal=await h.command('inspection.estimateFindings',stale,{status:409})
 assert.equal(refusal.error,'INSPECTION_FINDING')
 assert.equal((await h.command('inspection.estimateFindings',{...input,findings:[fixture.findings[2]]},{status:409})).error,'INSPECTION_RECIPE')
 await h.command('inspection.estimateFindings',input,{as:technician.cookie,status:403})
 assert.deepEqual((await h.state()).records,before)
 const mailCount=h.messages.length
 const quote=await submitPageForm(h,job,advisor,fixture)
 verifyDraft(quote,fixture,'admin')
 unchangedExceptDraft(before,(await h.state()).records,job.id)
 const savedPage=await (await h.request('/app/jobs/'+job.id,{as:advisor.cookie})).text()
 for(const expected of ['Unmapped finding · Rotor wear','Possible overlapping labor','Pad thickness 2.5 mm','Moisture 3.5 %','$280.63',...fixture.photos.slice(0,2).map(photo=>'/app/jobs/'+job.id+'/media/view/'+photo.id)])assert.ok(savedPage.includes(expected),expected)

 const asset=await h.command('asset.create',assetInput('ADV-001-agent'))
 const {job:next}=await booking(h,{asset,technicianId:technician.id,startAt:'2028-11-14T09:00:00Z',endAt:'2028-11-14T10:00:00Z'})
 const agentFixture=await seedFindingEstimate(h,next,technician)
 const key=await h.command('agent.create',{label:'Finding estimate agent'})
 const rpc=async(name,args)=>{
  const response=await h.request('/mcp',{method:'POST',as:'',headers:{
   authorization:'Bearer '+key.token,'MCP-Protocol-Version':'2026-07-28','Mcp-Method':'tools/call','Mcp-Name':name,
  },body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}}})
  assert.equal(response.status,200)
  const body=await response.json()
  assert.ok(body.result,JSON.stringify(body))
  return body.result
 }
 const policy=async rules=>{
  const response=await h.request('/agents/api/policy',{method:'PUT',body:{document:{schema:'rer-agent-policy/1',catalogue:'rer-agent-classes/1',rules,spend:{none:true}}}})
  assert.equal(response.status,200,await response.text())
 }
 const autonomous={id:'finding-estimate-autonomous',class:'*',do:'autonomous'}
 const prepare='mallet.estimates.prepare_from_findings',read='mallet.inspections.findings'
 await policy([{id:'finding-estimate-held',class:'sensitive',do:'approval',approver:['sponsor'],wait:'PT1H'},autonomous])
 before=(await h.state()).records
 const held=await rpc(prepare,{...agentFixture.jobInput,findings:agentFixture.findings,idempotency_key:randomUUID()})
 assert.equal(held.resultType,'input_required')
 assert.equal(held.structuredContent,undefined)
 const path='/agents/api/approvals/'+held._meta['com.runeditrun/approval'].id
 const {approval}=await h.api(path)
 const rejected=await h.api(path+'/reject',{revision:approval.revision,summary_sha256:approval.summary_sha256})
 assert.equal(rejected.approval.state,'rejected')
 assert.deepEqual((await h.state()).records,before)
 await policy([autonomous])
 assert.equal((await rpc(prepare,{...agentFixture.jobInput,findings:[fixture.findings[0]],idempotency_key:randomUUID()}))._meta['com.runeditrun/error'].code,'not_found')
 const current=await rpc(read,{jobId:next.id})
 assert.equal(current.isError,false)
 assert.equal(current.structuredContent.version,next.version)
 const findings=current.structuredContent.findings
 assert.deepEqual(new Set(findings.map(row=>row.selection.resultId)),new Set(agentFixture.findings.map(row=>row.resultId)))
 assert.equal(findings.find(row=>row.selection.resultId===agentFixture.current[0].id).photoId,agentFixture.photos[0].id)
 const args={...agentFixture.jobInput,findings:agentFixture.findings,idempotency_key:randomUUID()}
 const result=await rpc(prepare,args)
 assert.equal(result.isError,false,JSON.stringify(result))
 verifyDraft(result.structuredContent,agentFixture,'agent')
 assert.equal(result.structuredContent.revisions[0].preparedBy.attribution.for.id,(await h.state()).actor.id)
 assert.deepEqual((await rpc(prepare,args)).structuredContent,result.structuredContent)
 const after=(await h.state()).records
 assert.equal(after.estimate.length,before.estimate.length+1)
 unchangedExceptDraft(before,after,next.id)
 assert.equal(h.messages.length,mailCount)
}
