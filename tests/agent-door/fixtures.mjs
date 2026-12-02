import assert from 'node:assert/strict'
import { preparePrompts } from './prompts.mjs'
import { seedBackorder } from '../support/part-alternatives-journey.mjs'
import { randomUUID } from 'node:crypto'
import { authorise } from '../harness.mjs'
import { seedFindingEstimate } from '../support/finding-estimate-journey.mjs'
import { nativeReviewer } from './owner.mjs'
import { nativeDoor, seedRepair } from './preparation-fixtures.mjs'

export function personDoor({ request, origin, cookie }) {
 return async (path, body) => {
  const response = await request(origin + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
   headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  assert.equal(response.status, 200, 'native classification fixture request')
  return response.json()
 }
}

/** Separate person-created repairs keep the refusal independent of a consumed agent draft. */
export async function revisionFixtures(context) {
 const json = personDoor(context), command = (command, input) => json('/api/mallet/commands', { command, input })
 const technicianId = (await json('/auth/session')).operator.id
 const day = context.phase === 'autonomous' ? '08' : '09'
 const estimates = []
 for (const [index, frozen] of [true, false].entries()) {
  const label = `synthetic-mallet-classification-${context.phase}-${frozen ? 'frozen' : 'draft'}`
  const asset = await command('asset.create', { customerName: label, label: 'Workshop bicycle', identifier: randomUUID() })
  const hour = index === 0 ? '09' : '11', end = index === 0 ? '10' : '12'
  const job = await command('job.book', { assetId: asset.id, version: asset.version, title: label, technicianId, bayId: label,
   startAt: `2029-01-${day}T${hour}:00:00Z`, endAt: `2029-01-${day}T${end}:00:00Z` })
  let estimate = await command('estimate.prepare', { jobId: job.id, version: job.version,
   lines: [{ kind: 'labor', description: 'Original brake inspection', quantity: 1, unitCents: 1700 }] })
  if (frozen) {
   estimate = await command('estimate.approve', { estimateId: estimate.id, version: estimate.version, revision: 1 })
   estimate = await command('estimate.markSent', { estimateId: estimate.id, version: estimate.version, revision: 1, method: 'printed' })
   estimate = await command('estimate.authorise', { estimateId: estimate.id, version: estimate.version, revision: 1,
    lineIds: estimate.revisions[0].lines.map(line => line.id), customerName: label, method: 'signed', evidence: 'Synthetic customer signed the exact printed original brake inspection.' })
  }
  estimates.push(estimate)
 }
 return { frozen: estimates[0], draft: estimates[1] }
}

/** A new native repair keeps replay admission independent of consumed drafts. */
export default async function prepare(context) {
 const { phase, request, origin, cookie } = context
 try { if (phase === 'autonomous') await preparePrompts(context) } catch (error) { console.error('Prompt preparation assertion:', error.message); throw error }
 const values = {}
 if (['autonomous','held','blocked:sensitive'].includes(phase)) {
  const json=personDoor(context)
  if(phase==='blocked:sensitive'){
   const door=nativeDoor(context),reviewer=nativeReviewer(origin)
   await seedRepair(door,0,reviewer,{identifier:'ADV-001-BLOCK-ESTIMATE',day:'2029-01-15'})
   await seedRepair(door,2,reviewer,{identifier:'ADV-001-BLOCK-INVOICE',day:'2029-01-16'})
  }
  const h={
   api:async(path,body,{method='POST'}={})=>{
    const response=await request(origin+path,{method,redirect:'manual',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)})
    assert.equal(response.status,200,'Native inspection evidence fixture')
    return response.json()
   },
   command:(command,input)=>json('/api/mallet/commands',{command,input}),
   state:()=>json('/api/mallet/state'),
  }
  const technician={id:(await json('/auth/session')).operator.id,cookie}
  const asset=await h.command('asset.create',{customerName:'Synthetic brake customer',label:'Passenger vehicle',identifier:randomUUID()})
  const day={autonomous:'12',held:'13','blocked:sensitive':'14'}[phase]
  let job=await h.command('job.book',{assetId:asset.id,version:asset.version,title:'Inspection estimate proof',technicianId:technician.id,bayId:'Inspection proof bay',startAt:`2029-01-${day}T09:00:00Z`,endAt:`2029-01-${day}T10:00:00Z`})
  const original=await h.command('estimate.prepare',{jobId:job.id,version:job.version,lines:[{kind:'labor',description:'Brake inspection',quantity:1,unitCents:1700}]})
  await authorise(h,original)
  job=(await h.state()).records.job.find(row=>row.id===job.id)
  await seedFindingEstimate(h,job,technician)
  values.findingRepair = {id:job.id}
 }
 const backorderOffset = {autonomous:48,held:72,'blocked:sensitive':96}[phase]
 if (backorderOffset !== undefined) {
  const json = personDoor(context)
  const { refs, reference, shipTo } = await seedBackorder({
   command: (command,input) => json('/api/mallet/commands',{command,input}),
   state: () => json('/api/mallet/state'),
  },backorderOffset)
  values.backorder = { ...refs, reference, shipTo }
 }
 if (phase !== 'replay') return { values }
 const json = async (path, body) => {
  const response = await request(origin + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
   headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  assert.equal(response.status, 200, 'native replay fixture request')
  return response.json()
 }
 const command = (command, input) => json('/api/mallet/commands', { command, input })
 const technicianId = (await json('/auth/session')).operator.id
 const asset = await command('asset.create', { customerName: 'Cedar Replay Workshop', customerEmail: '', label: 'Commuter bicycle', identifier: 'REPLAY-ADMISSION' })
 await command('job.book', { assetId: asset.id, version: asset.version, title: 'Replay admission brake estimate', technicianId, bayId: 'Replay bench', startAt: '2028-12-10T09:00:00Z', endAt: '2028-12-10T10:00:00Z' })
 return { values: {} }
}
