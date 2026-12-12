// Run only in private, independent clones of the exact revision under test.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {workshop} from './support/installed-workshop.mjs'

const scratch = await mkdtemp(join(tmpdir(),'mallet-restore-'))
const source = join(scratch,'first-shop'), target = join(scratch,'restored-shop')
const env = { ...process.env, BROWSER:'none', WRANGLER_SEND_METRICS:'false', CI:'true' }
for (const name of ['GH_TOKEN','GITHUB_TOKEN','RER_LOCAL_OPERATION','RER_LOCAL_STATE_PATH']) delete env[name]

function command(cwd, tool, args, expected=0) {
 const result = spawnSync(tool,args,{cwd,env,encoding:'utf8',timeout:600000,maxBuffer:16*1024*1024})
 // Never echo CLI output or Open credentials. Keep only structured error codes and launch phases.
 const events = result.stdout?.split('\n').flatMap(line=>{
  try { return [JSON.parse(line)] } catch { return [] }
 }) ?? []
 const error = events.find(e=>e.event==='error')?.code
 const phase = events.findLast(e=>e.event==='startup')?.phase
 assert.equal(result.status,expected,[tool,args[0],args[2],args[3],result.error?.code,error,phase].filter(Boolean).join(' '))
 return {output:result.stdout,events,error}
}
const rer = (cwd,args,code)=>command(cwd,'pnpm',['exec','rer',...args,'--json',...(args.includes('--stop')?[]:['--no-queue'])],code)
const sql = (cwd,query)=>JSON.parse(command(cwd,'pnpm',['exec','wrangler','d1','execute','foundation','--local','--persist-to','.wrangler/state','--json','--command',query]).output)[0].results
async function open(cwd,verb,previous) {
 try {
  const {events} = rer(cwd,[verb,'--detach'])
  const ready = events.find(e=>e.event==='ready')
  assert.ok(ready?.openUrl,verb+' announced Open')
  console.log(verb+' ready with owner entry')
  return await workshop(ready,previous)
 } finally { rer(cwd,[verb,'--stop']) }
}
try {
 const head = command(process.cwd(),'git',['rev-parse','HEAD']).output.trim()
 for (const cwd of [source,target]) {
  command(scratch,'git',['clone','--no-local',process.cwd(),cwd])
  assert.equal(command(cwd,'git',['rev-parse','HEAD']).output.trim(),head)
  command(cwd,'pnpm',['install','--frozen-lockfile'])
  rer(cwd,['install'])
 }
 const previous = await open(source,'dev')
 const expiry = Math.floor(Date.now()/1000)+3600
 sql(source,`INSERT INTO agent_door_access_revocations VALUES('issuer','https://shop.example.test','business','first','denied',${expiry})`)
 sql(source,`INSERT INTO agent_door_installer_grants(id,token_hash,request_jti,kid,agent,agent_name,job,scopes,sponsor,issued_at,expires_at) VALUES('grant','synthetic-hash','request','kid','agent','Agent','workshop-read','[]','owner',0,${expiry*1000})`)
 const file = join(scratch,'workshop.rer')
 rer(source,['export','--output',file])
 const bytes = await readFile(file)
 const truncated = join(scratch,'partial.rer')
 await writeFile(truncated,bytes.subarray(0,100),{mode:0o600})
 assert.equal(rer(target,['import','--input',truncated],2).error,'invalid_archive')
 const restore = ['import','--input',file,'--non-interactive']
 rer(target,restore)
 console.log('Truncated archive refused. Empty installation accepted the complete archive without --yes.')
 const check = () => {
  assert.deepEqual(sql(target,'SELECT token_id,token_exp FROM agent_door_access_revocations'),[{token_id:'denied',token_exp:expiry}])
  assert.deepEqual(sql(target,'SELECT id FROM agent_door_installer_grants'),[])
  return sql(target,'SELECT kind,id,revision,value FROM mallet_records ORDER BY kind,id')
 }
 const records = check()
 assert.ok(records.length>0)
 for (const flags of [[],['--yes']]) {
  assert.equal(rer(target,[...restore,...flags],4).error,'restore_refused')
  assert.deepEqual(check(),records)
 }
 console.log('Both occupied restores refused. Workshop records and live denial preserved, installer grant absent.')
 rer(target,['setup','--owner-email','restored@example.test','--owner-name','Restored Owner'])
 await open(target,'preview',previous)
 check()
} finally {
 await rm(scratch,{recursive:true,force:true})
}
