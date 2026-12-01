import {builtinModules} from 'node:module'
import {resolve} from 'node:path'
import {build} from 'esbuild'

const builtins=new Set(builtinModules.map(name=>name.replace(/^node:/,'')))

// Mirror the production Worker's native Node compatibility for CommonJS packages.
// Dependencies stay bundled; built-in calls use workerd's actual implementations.
function malletConfigPlugin({branding,profile}) {
 const files = new Map([[resolve('src/branding.json'),branding],[resolve('src/mallet/profile.json'),profile]])
 return {name:'mallet-config',setup(plugin){
  plugin.onLoad({filter:/[/\\](branding|profile)\.json$/},({path})=>{
   const value=files.get(path)
   if(value!==undefined)return {contents:JSON.stringify(value),loader:'json'}
  })
 }}
}

export function workerBundle(entry,clock,plugins=[],malletConfig){
 if(clock&&!Number.isFinite(Date.parse(clock)))throw Error("Invalid test clock")
 const clockScript=clock?`const TestDate=globalThis.Date;globalThis.Date=class extends TestDate{constructor(...args){if(args.length)super(...args);else super(${Date.parse(clock)})}static now(){return ${Date.parse(clock)}}};`:""
 return build({entryPoints:[entry],bundle:true,write:false,format:'esm',platform:'neutral',mainFields:['module','main'],target:'es2022',external:['node:*','cloudflare:*'],banner:{js:"import {createRequire as workerCreateRequire} from 'node:module';const require=workerCreateRequire('/bundle/mallet-worker.mjs');"+clockScript},plugins:[...plugins,{name:'worker-node-builtins',setup(plugin){plugin.onResolve({filter:/^[a-z][a-z0-9_]*(?:\/[a-z0-9_]+)?$/},args=>builtins.has(args.path)?{path:'node:'+args.path,external:true}:undefined)}},...(malletConfig?[malletConfigPlugin(malletConfig)]:[])]})
}
