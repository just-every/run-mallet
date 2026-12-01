// The app's frame on every screen: the left rail (car mark, sections, who is signed in), the top bar (today and
// New repair order) and the page heading. Visual authority: the owner-picked Shop Board (desk 17 Oct).
import branding from '../../branding.json'
import {ink} from '../../base/theme-frame'
import {RESTORE_SCRIPT} from '../restore/browser'
import {MEDIA_SCRIPT} from './media'
import {SECURITY_SCRIPT} from './security-script'
import type { Actor } from '../auth'
import {e,initials,role,when,LOCAL_TIMES} from './common'
import {ICONS,icon} from './icons'

export type Section='board'|'jobs'|'customers'|'approvals'|'move-in'|'data'|'tax'|'inventory'|'people'
// Figures beside a section's name, when the page knows them.
export type Counts=Partial<Record<Section,number>>
export type Frame={section?:Section|null,counts?:Counts,subtitle?:string,aside?:string,heading?:boolean,media?:boolean,restore?:boolean,security?:boolean,refresh?:number,liveBoard?:boolean,customerBrand?:boolean}

const sections:[Section|'settings',string,string,string][]=[
 ['board','/app','Board','board'],['jobs','/app/jobs','Repair orders','document'],['customers','/app/customers','Customers','people'],['approvals','/app/approvals','Approvals','check'],
 ['inventory','/app/inventory','Stock & receiving','box'],
 ['move-in','/app/move-in','Move in','box'],['data','/app/data','Data & access','key'],['people','/app/people','People','people'],['tax','/app/tax','Shop tax','percent'],['settings','/auth/settings/identity','Sign-in settings','gear'],
]

const digest=async(text:string)=>btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))))
let scriptHash:Promise<string>|undefined
let boardTimesHash:Promise<string>|undefined
let mediaHash:Promise<string>|undefined
let restoreHash:Promise<string>|undefined
let securityHash:Promise<string>|undefined
const customerAccent = /^#[0-9a-f]{6}$/i.test(branding.primaryColor)
 ? `.app.customer-intake form>button{background:${branding.primaryColor};border-color:${branding.primaryColor};color:${ink(branding.primaryColor)}}.app.customer-intake form>button:hover{filter:brightness(.9)}`
 : ''
let customerAccentHash:Promise<string>|undefined

function rail(actor:Actor,current:Section|null,counts:Counts) {
 const security:['settings',string,string,string]=['settings','/app/security','My security','key']
 const allowed=actor.staff?[['data','/app/staff','Staff workspace','document'],security] as typeof sections
  : actor.role==='member'?[...sections.filter(([id])=>['board','jobs','customers'].includes(id)),security]
  : sections.filter(([id])=>id!=='people'||actor.role==='owner'||actor.role==='admin')
 const links=allowed.map(([id,href,label,glyph])=>`<a href="${href}"${id===current?' aria-current="page"':''}>${icon(glyph)}<span>${e(label)}</span>${counts[id as Section]?`<span class="count">${counts[id as Section]}</span>`:''}</a>`).join('')
 return `<aside class="rail"><a class="brand" href="/app"><img src="/brand/mark.svg" alt="" width="40" height="40"><span data-rer-name>Mallet</span></a><nav class="navlinks" aria-label="Main">${links}</nav><div class="profile"><span class="avatar" aria-hidden="true">${e(initials(actor.name))}</span><p><strong>${e(actor.name)}</strong><span>${e(actor.staff?.role??role(actor.role))}</span></p></div></aside>`
}

export async function page(title:string,body:string,actor?:Actor,status=200,frame:Frame={}) {
 scriptHash??=digest(LOCAL_TIMES)
 const timesScript=frame.liveBoard?`(()=>{const update=()=>{${LOCAL_TIMES}};update();document.addEventListener('mallet:board-updated',update)})()`:LOCAL_TIMES
 if(frame.liveBoard)boardTimesHash??=digest(timesScript)
 if(frame.media)mediaHash??=digest(MEDIA_SCRIPT)
 if(frame.restore)restoreHash??=digest(RESTORE_SCRIPT)
 if(frame.security)securityHash??=digest(SECURITY_SCRIPT)
 const useCustomerAccent=frame.customerBrand && customerAccent
 if(useCustomerAccent)customerAccentHash??=digest(customerAccent)
 const name=frame.customerBrand?e(branding.name):'Mallet'
 const {counts={},subtitle='',aside='',heading=true}=frame,section=frame.section===undefined?'board':frame.section
 const top=actor?`<header class="topbar"><p class="date">${when(new Date().toISOString(),undefined,'today')}</p>${actor.role==='member'?'':`<a class="button primary new" href="/app/customers#add">${icon('plus')}<span>New repair order</span></a>`}</header>`:''
 const head=heading?`<header class="heading"><h1>${e(title)}</h1>${subtitle?`<p>${subtitle}</p>`:''}</header>`:''
 // With no one signed in (first-run setup), the page is one centered card under the car mark, as Base's own doors.
 const lockup=actor?'':`<a class="brand" href="/"><img src="/brand/mark.svg" alt="" width="40" height="40"><span data-rer-name>${name}</span></a>`
 const main=`<main class="main">${lockup}${head}${body}</main>`
 const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${frame.refresh?`<meta http-equiv="refresh" content="${frame.refresh}">`:''}<title>${e(title)} · ${name}</title><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" type="image/svg+xml" href="/brand/favicon-32.svg"><link rel="preload" href="/fonts/inter/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/fonts/inter-tight/inter-tight-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/site/tokens.css"><link rel="stylesheet" href="/app/shell.css"><link rel="stylesheet" href="/app/forms.css"><link rel="stylesheet" href="/app/board.css">${frame.media?'<link rel="stylesheet" href="/app/media.css">':''}${useCustomerAccent?`<style>${customerAccent}</style>`:''}</head>`
  +`<body class="app${frame.customerBrand?' customer-intake':''}">${ICONS}<div class="shell${actor?'':' bare'}">${actor?rail(actor,section,counts):''}<div class="workspace">${top}${aside?`<div class="layout">${main}${aside}</div>`:main}</div></div><script>${timesScript}</script>${frame.liveBoard?'<script src="/app/board-live.js" defer></script>':''}${frame.media?`<script>${MEDIA_SCRIPT}</script>`:''}${frame.restore?`<script>${RESTORE_SCRIPT}</script>`:''}${frame.security?`<script>${SECURITY_SCRIPT}</script>`:''}</body></html>`
 return new Response(html,{status,headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'strict-origin','x-content-type-options':'nosniff','content-security-policy':`default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; style-src 'self'${useCustomerAccent?` 'sha256-${await customerAccentHash}'`:''}; font-src 'self'; img-src 'self'${frame.media?' blob:':''}; ${frame.media?"connect-src 'self'; media-src 'self' blob:; ":frame.restore||frame.security||frame.liveBoard?"connect-src 'self'; ":''}script-src 'sha256-${await (frame.liveBoard?boardTimesHash:scriptHash)}'${frame.liveBoard?" 'self'":''}${frame.media?` 'sha256-${await mediaHash}'`:''}${frame.restore?` 'sha256-${await restoreHash}'`:''}${frame.security?` 'sha256-${await securityHash}'`:''}`}})
}
