import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {archive,assetInput,booking,installation,restore,run} from '../harness.mjs'

export async function recallJourney() {
 const fixture=JSON.parse(await readFile(new URL('../fixtures/nhtsa-recalls.json',import.meta.url),'utf8'))
 const search={make:'Honda',model:'Accord',modelYear:2018}
 const sourceUrl='https://api.nhtsa.gov/recalls/recallsByVehicle?make=Honda&model=Accord&modelYear=2018'
 const selected=fixture.matches.results[1],campaignNumber=selected.NHTSACampaignNumber
 const calls=[]
 const outboundService=request=>{
  calls.push(request.url)
  const url=new URL(request.url)
  assert.equal(url.origin+url.pathname,'https://api.nhtsa.gov/recalls/recallsByVehicle')
  assert.deepEqual([...url.searchParams.keys()],['make','model','modelYear'])
  assert.equal(request.method,'GET')
  assert.equal(request.headers.get('cookie'),null)
  assert.equal(request.headers.get('authorization'),null)
  if(url.searchParams.get('model')==='No campaigns')return Response.json(fixture.empty,{status:400})
  if(url.searchParams.get('model')==='Feed down')return new Response('Service unavailable',{status:503})
  if(url.searchParams.get('model')==='Invalid response')return Response.json({Count:1,results:[]})
  assert.equal(request.url,sourceUrl)
  return Response.json(fixture.matches)
 }
 await run(async h=>{
  const tech=await h.person('recall-tech@example.test'),unassigned=await h.person('recall-other@example.test')
  const asset=await h.command('asset.create',{...assetInput(),label:'2018 Honda Accord',identifier:'SHOP-VEHICLE-ID'})
  const {job}=await booking(h,{asset,technicianId:tech.id})
  const jobPath='/app/jobs/'+job.id,params={jobId:job.id,version:job.version,...search}
  const as={as:tech.cookie}
  const form=(command,input)=>h.mf.dispatchFetch(h.origin+'/app/actions',{
   method:'POST',redirect:'manual',headers:{origin:h.origin,cookie:tech.cookie},body:new URLSearchParams({command,...input}),
  })

  const repair=await h.request(jobPath,as)
  assert.equal(repair.status,200)
  assert.match(await repair.text(),/Vehicle recalls.*Look up recalls/s)
  assert.equal((await h.command('diagnosis.recallLookup',params,{as:'',status:401})).error,'sign_in_required')
  assert.equal((await h.command('diagnosis.recallLookup',params,{as:unassigned.cookie,status:403})).error,'FORBIDDEN')
  assert.equal((await h.command('diagnosis.recallAttach',{...params,campaignNumber},{as:unassigned.cookie,status:403})).error,'FORBIDDEN')
  assert.equal((await h.command('diagnosis.recallLookup',{...params,modelYear:18},{...as,status:400})).error,'INPUT')
  assert.deepEqual(calls,[],'Refused lookups do not call NHTSA')

  const results=await form('diagnosis.recallLookup',params)
  assert.equal(results.status,200)
  const html=await results.text()
  assert.match(html,/Recalls for 2018 Honda Accord/)
  assert.match(html,/Model-level matches/)
  for(const match of fixture.matches.results)assert.ok(html.includes('Campaign '+match.NHTSACampaignNumber))
  assert.match(html,/NHTSA public recall feed.*Attach campaign/s)
  assert.match(html,new RegExp('name="campaignNumber" value="'+campaignNumber+'"'))
  assert.deepEqual(calls,[sourceUrl],'Only year, make and model reach the public feed')
  assert.deepEqual((await h.state(as)).records.recallReference,[],'Looking up possible recalls does not attach them')

  const empty=await form('diagnosis.recallLookup',{...params,model:'No campaigns'})
  assert.equal(empty.status,200)
  assert.match(await empty.text(),/No model-level matches returned by NHTSA/)
  const down=await form('diagnosis.recallLookup',{...params,model:'Feed down'})
  assert.equal(down.status,502)
  const failure=await down.text()
  assert.match(failure,/The NHTSA recall lookup failed/)
  assert.doesNotMatch(failure,/No model-level matches/)
  const malformed=await h.command('diagnosis.recallLookup',{...params,model:'Invalid response'},{...as,status:502})
  assert.equal(malformed.error,'RECALL_LOOKUP_FAILED')
  const wrongCampaign=await h.command('diagnosis.recallAttach',{...params,campaignNumber:'99V999000'},{...as,status:404})
  assert.equal(wrongCampaign.error,'RECALL_NOT_FOUND')
  assert.deepEqual((await h.state(as)).records.recallReference,[])

  const attached=await form('diagnosis.recallAttach',{...params,campaignNumber})
  assert.equal(attached.status,303)
  assert.equal(attached.headers.get('location'),jobPath+'#recalls')
  const [saved]=(await h.state(as)).records.recallReference
  assert.equal(saved.jobId,job.id)
  assert.deepEqual(saved.search,search)
  assert.deepEqual(saved.campaign,{number:campaignNumber,component:selected.Component,summary:selected.Summary})
  assert.deepEqual(saved.source,{provider:'NHTSA',url:sourceUrl,retrievedAt:saved.source.retrievedAt})
  assert.ok(Number.isFinite(Date.parse(saved.source.retrievedAt)))
  assert.equal(saved.by.id,tech.id)
  const replay=await h.command('diagnosis.recallAttach',{...params,campaignNumber,source:{url:'https://untrusted.example.test/'}},as)
  assert.deepEqual(replay,saved,'A repeat keeps the original reference and its provenance')
  assert.deepEqual((await h.state({as:unassigned.cookie})).records.recallReference,[])

  const networkCalls=calls.length
  await h.restart()
  const reloaded=await h.request(jobPath,as)
  assert.equal(reloaded.status,200)
  const reloadedHtml=await reloaded.text()
  assert.match(reloadedHtml,new RegExp('Campaign '+campaignNumber))
  assert.match(reloadedHtml,/https:\/\/api\.nhtsa\.gov\/recalls\/recallsByVehicle\?make=Honda&amp;model=Accord&amp;modelYear=2018/)
  assert.match(reloadedHtml,/Model-level matches/)
  assert.doesNotMatch(reloadedHtml,/Campaign 18V629000/)
  assert.deepEqual((await h.state(as)).records.recallReference,[saved])
  assert.equal(calls.length,networkCalls,'Readback needs only the installation database')

  const fresh=await installation({outboundService})
  try{
   assert.equal((await fresh.state()).records.recallReference,undefined)
   await restore(fresh,await archive(h))
   assert.deepEqual((await fresh.state()).records.recallReference,[saved])
  }finally{await fresh.close()}
 },{outboundService})
}
