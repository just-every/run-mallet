// The app's frame on every screen: the left rail (car mark, sections, who is signed in), the top bar (today and
// New repair order) and the page heading. Visual authority: the owner-picked Shop Board (desk 17 Oct).
import {RESTORE_SCRIPT} from '../restore/browser'
import {MEDIA_SCRIPT} from './media'
import {COUNTER_PRINT_SCRIPT} from './counter-print'
import {SECURITY_SCRIPT} from './security-script'
import type { Actor } from '../auth'
import {e,initials,role,when,LOCAL_TIMES} from './common'
import {ICONS,icon} from './icons'
import branding from '../../branding.json'
import {ink} from '../../base/theme-frame'
import {edition} from '../profile'

export type Section='board'|'jobs'|'customers'|'approvals'|'move-in'|'data'|'tax'|'inventory'|'counter'
// Figures beside a section's name, when the page knows them.
export type Counts=Partial<Record<Section,number>>
export type Frame={section?:Section|null,counts?:Counts,subtitle?:string,aside?:string,heading?:boolean,media?:boolean,restore?:boolean,security?:boolean,refresh?:number,liveBoard?:boolean,counterPrint?:boolean}

const sections:[Section|'settings',string,string,string][]=[
 ['board','/app','Board','board'],['jobs','/app/jobs','Repair orders','document'],['customers','/app/customers','Customers','people'],['approvals','/app/approvals','Approvals','check'],
 ['counter','/app/counter','Retail counter','document'],
 ['inventory','/app/inventory','Stock & receiving','box'],
 ['move-in','/app/move-in','Move in','box'],['data','/app/data','Data & access','key'],['tax','/app/tax','Shop tax','percent'],['settings','/auth/settings/identity','Sign-in settings','gear'],
]

const digest=async(text:string)=>btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))))
let scriptHash:Promise<string>|undefined
let boardTimesHash:Promise<string>|undefined
let mediaHash:Promise<string>|undefined
let restoreHash:Promise<string>|undefined
let securityHash:Promise<string>|undefined
let printHash:Promise<string>|undefined
let accentHash:Promise<string>|undefined
const accent = /^#[0-9a-f]{6}$/i.test(branding.primaryColor) && branding.primaryColor.toLowerCase() !== '#2a0a2b'
  ? `:root{--plum:${branding.primaryColor};--app-accent:${branding.primaryColor};--app-accent-text:${ink(branding.primaryColor)}}`
  : ''
const brand = `<img src="/brand/mark.svg" alt="" width="40" height="40"><span data-rer-name>${e(branding.name)}</span>`

const registerSections: typeof sections = [
 ['customers','/app/customers',edition.copy.register,'people'],['jobs','/app/jobs',edition.copy.bookings,'document'],
 ['data','/app/data','Data & access','key'],['settings','/auth/settings/identity','Sign-in settings','gear'],
]

function rail(actor:Actor,current:Section|null,counts:Counts) {
 const allowed=actor.staff?[['data','/app/staff','Staff workspace','document'],...sections.filter(([id])=>id==='counter'&&['cashier','manager'].includes(actor.staff!.role)),['settings','/app/security','My security','key']] as typeof sections:edition.registerHome?registerSections:sections.filter(([id])=>id!=='counter'||actor.role==='owner'||actor.role==='admin')
 const links=allowed.map(([id,href,label,glyph])=>`<a href="${href}"${id===current?' aria-current="page"':''}>${icon(glyph)}<span>${e(label)}</span>${counts[id as Section]?`<span class="count">${counts[id as Section]}</span>`:''}</a>`).join('')
 return `<aside class="rail"><a class="brand" href="/app">${brand}</a><nav class="navlinks" aria-label="Main">${links}</nav><div class="profile"><span class="avatar" aria-hidden="true">${e(initials(actor.name))}</span><p><strong>${e(actor.name)}</strong><span>${e(actor.staff?.role??role(actor.role))}</span></p></div></aside>`
}

export async function page(title:string,body:string,actor?:Actor,status=200,frame:Frame={}) {
 scriptHash??=digest(LOCAL_TIMES)
 const timesScript=frame.liveBoard?`(()=>{const update=()=>{${LOCAL_TIMES}};update();document.addEventListener('mallet:board-updated',update)})()`:LOCAL_TIMES
 if(frame.liveBoard)boardTimesHash??=digest(timesScript)
 if(frame.media)mediaHash??=digest(MEDIA_SCRIPT)
 if(frame.restore)restoreHash??=digest(RESTORE_SCRIPT)
 if(frame.security)securityHash??=digest(SECURITY_SCRIPT)
 if(frame.counterPrint)printHash??=digest(COUNTER_PRINT_SCRIPT)
 if(accent)accentHash??=digest(accent)
 const {counts={},subtitle='',aside='',heading=true}=frame,section=frame.section===undefined?'board':frame.section
 const top=actor?`<header class="topbar"><p class="date">${when(new Date().toISOString(),undefined,'today')}</p>${actor.role==='member'?'':`<a class="button primary new" href="/app/customers#add">${icon('plus')}<span>${e(edition.copy.addRecord)}</span></a>`}</header>`:''
 const head=heading?`<header class="heading"><h1>${e(title)}</h1>${subtitle?`<p>${subtitle}</p>`:''}</header>`:''
 // With no one signed in (first-run setup), the page is one centered card under the car mark, as Base's own doors.
 const lockup=actor?'':`<a class="brand" href="/">${brand}</a>`
 const main=`<main class="main">${lockup}${head}${body}</main>`
 const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${frame.refresh?`<meta http-equiv="refresh" content="${frame.refresh}">`:''}<title>${e(title)} · ${e(branding.name)}</title><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" type="image/svg+xml" href="/brand/favicon-32.svg"><link rel="preload" href="/fonts/inter/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/fonts/inter-tight/inter-tight-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/site/tokens.css"><link rel="stylesheet" href="/app/shell.css"><link rel="stylesheet" href="/app/forms.css"><link rel="stylesheet" href="/app/board.css">${frame.media?'<link rel="stylesheet" href="/app/media.css">':''}${frame.counterPrint?'<link rel="stylesheet" href="/app/counter-print.css">':''}${accent?`<style>${accent}</style>`:''}</head>`
  +`<body class="app${frame.counterPrint?' counter-print':''}">${ICONS}<div class="shell${actor?'':' bare'}">${actor?rail(actor,section,counts):''}<div class="workspace">${top}${aside?`<div class="layout">${main}${aside}</div>`:main}</div></div><script>${timesScript}</script>${frame.liveBoard?'<script src="/app/board-live.js" defer></script>':''}${frame.media?`<script>${MEDIA_SCRIPT}</script>`:''}${frame.restore?`<script>${RESTORE_SCRIPT}</script>`:''}${frame.security?`<script>${SECURITY_SCRIPT}</script>`:''}${frame.counterPrint?`<script>${COUNTER_PRINT_SCRIPT}</script>`:''}</body></html>`
 return new Response(html,{status,headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'strict-origin','x-content-type-options':'nosniff','content-security-policy':`default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; style-src 'self'${accent?` 'sha256-${await accentHash}'`:''}; font-src 'self'; img-src 'self'${frame.media?' blob:':''}; ${frame.media?"connect-src 'self'; media-src 'self' blob:; ":frame.restore||frame.security||frame.liveBoard?"connect-src 'self'; ":''}script-src 'sha256-${await (frame.liveBoard?boardTimesHash:scriptHash)}'${frame.liveBoard?" 'self'":''}${frame.media?` 'sha256-${await mediaHash}'`:''}${frame.restore?` 'sha256-${await restoreHash}'`:''}${frame.security?` 'sha256-${await securityHash}'`:''}${frame.counterPrint?` 'sha256-${await printHash}'`:''}`}})
}
