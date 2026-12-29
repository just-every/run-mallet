import {edition} from '../profile'

export const e=(v:unknown):string=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
export const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',currencyDisplay:'narrowSymbol'}).format((cents??0)/100)
export const hidden=(name:string,value:unknown)=>`<input type="hidden" name="${e(name)}" value="${e(value)}">`
export const field=(label:string,name:string,type='text',value:unknown='',extra='')=>`<label>${e(label)}<input name="${e(name)}" type="${type}" value="${e(value)}" ${extra}></label>`
export const select=(label:string,name:string,options:[string,string][],selected='',required=false)=>`<label>${e(label)}<select name="${e(name)}"${required?' required':''}>${options.map(([value,text])=>`<option value="${e(value)}"${value===selected?' selected':''}>${e(text)}</option>`).join('')}</select></label>`
export const area=(label:string,name:string,value='',extra='')=>`<label>${e(label)}<textarea name="${e(name)}" ${extra}>${e(value)}</textarea></label>`
export const form=(command:string,content:string,button:string,values:Record<string,unknown>={},kind='')=>`<form method="post" action="/app/actions"${kind?` class="${kind}"`:''}>${hidden('command',command)}${Object.entries(values).map(([k,v])=>hidden(k,v)).join('')}${content}<button>${e(button)}</button></form>`
// A card: its title (with an optional status pill or step figure beside it) and content.
export const box=(title:string,content:string,{pill='',step='',extra='',id=''}:{pill?:string,step?:string|number,extra?:string,id?:string}={})=>`<section${id?` id="${e(id)}"`:''} class="card${extra?` ${extra}`:''}">${pill?'<div class="card-head">':''}<h2>${step!==''?`<span class="step">${e(step)}</span>`:''}${e(title)}</h2>${pill}${pill?'</div>':''}${content}</section>`
// Technicians are stored as operator IDs; show the operator's name (free text from older bookings is shown as typed, and an operator who is gone is not shown as an ID).
export type Names=Record<string,string>
export const person=(names:Names,id:unknown)=>(Object.hasOwn(names,String(id))?names[String(id)]:undefined)??(/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(id))?'Former team member':String(id??''))
// A text whose hyphenated words (CR-V, F-150, 45,000-mile) never break at the hyphen.
export const nobr=(value:unknown)=>e(value).replace(/\S*-\S*/g,word=>`<span class="nobr">${word}</span>`)
// How a person's role reads on screen.
const roleNames:Record<string,string>={owner:'Owner',admin:edition.copy.adminRole,member:edition.copy.memberRole,agent:'Agent'}
export const role=(value:unknown)=>roleNames[String(value)]??'Team member'
export const initials=(name:string)=>name.split(/\s+/).filter(Boolean).slice(0,2).map(w=>w[0]!.toUpperCase()).join('')
// A status pill; its tone picks one of the board's chip colours (cyan selection, amber waiting, green done, violet working).
export type Tone=''|'cyan'|'amber'|'green'|'violet'|'red'
export const badge=(value:unknown,tone:Tone='')=>`<span class="pill${tone?` ${tone}`:''}" title="${e(value)}">${e(value)}</span>`
export const tones:Record<string,Tone>={booked:'',working:'violet',completed:'green',invoiced:'',draft:'amber',approved:'cyan',sent:'amber',authorised:'green',declined:'amber',exported:''}
const labels:Record<string,string>={booked:'Booked',working:'Working',completed:'Completed',invoiced:'Invoiced',draft:'Draft',approved:'Approved',sent:'Sent',authorised:'Authorized',declined:'Declined',exported:'Exported'}
export const status=(value:string)=>badge(labels[value]??value,tones[value]??'')
export const rows=(state:any,kind:string):any[]=>state.records[kind]??[]
// A list row whose whole area is one link; the chevron shows on phones.
export const linkRow=(href:string,title:string,meta:string,pill='')=>`<li><a class="row" href="${e(href)}"><span class="row-title"><span class="row-name">${e(title)}</span>${pill}</span><span class="row-meta">${meta}</span></a></li>`
export const join=(...parts:unknown[])=>parts.filter(part=>part!==undefined&&part!==null&&part!=='').map(e).join(' · ')

// Times are stored as UTC ISO strings and shown in the browser's own timezone: the script below rewrites each [data-at]
// with the same formats; without JavaScript the server's UTC rendering stays. Formats:
// time "Oct 19, 9:00 am – 10:00 am EDT" · date "Oct 19" · date-year "Oct 19, 2026" · clock "9:12 am" ·
// short "9:12 am" today, "Tue Oct 20, 10:30 am" within a week either side, else "Oct 27, 8:00 am" · card "9:12 am" today,
// else "Tue Oct 20" · today "Mon Oct 19, 2026 · 9:41 am". A weekday never shows without its date: a week apart they read alike.
// Across a clock change or within a repeated hour, label both ends. Zone names can differ by one letter or even stay the same.
// Visit times use the offset at each instant. A nonbreaking space and a minus sign keep "1:15 am" and "UTC−04:00" intact.
export type Show='time'|'date'|'date-year'|'clock'|'short'|'card'|'today'|'visit'
const visitOptions={
 weekday:'short',month:'short',day:'numeric',year:'numeric',
 hour:'numeric',minute:'2-digit',hour12:true,timeZoneName:'longOffset'
} as const
const stamp=(at:string,until:string|undefined,show:string,timeZone:string,now:Date)=>{
 const parts=(d:Date,o:Intl.DateTimeFormatOptions)=>Object.fromEntries(new Intl.DateTimeFormat('en-US',{...o,timeZone}).formatToParts(d).map(x=>[x.type,x.value]))
 const day=(d:Date)=>{const x=parts(d,{day:'numeric',month:'short',year:'numeric'});return x.month+' '+x.day}
 const year=(d:Date)=>parts(d,{year:'numeric'}).year
 const time=(d:Date)=>{const x=parts(d,{hour:'numeric',minute:'2-digit',hour12:true});return x.hour+':'+x.minute+' '+String(x.dayPeriod).toLowerCase()}
 const a=new Date(at)
 if(show==='date-year')return day(a)+', '+year(a)
 if(show==='date')return day(a)
 if(show==='clock')return time(a)
 if(show==='today'){const x=parts(a,{weekday:'short'});return x.weekday+' '+day(a)+', '+year(a)+' · '+time(a)}
 if(show==='visit'){
  const x=parts(a,visitOptions)
  const offset=x.timeZoneName.replace(/^GMT/,'UTC').replace('-','−')
  return `${x.weekday} ${x.month} ${x.day}, ${x.year} · ${x.hour}:${x.minute}\u00a0${x.dayPeriod.toLowerCase()} ${offset}`
 }
 if(show==='short'||show==='card'){if(day(a)===day(now)&&year(a)===year(now))return time(a);const wd=parts(a,{weekday:'short'}).weekday;if(show==='card')return wd+' '+day(a);if(Math.abs(a.getTime()-now.getTime())<6*864e5)return wd+' '+day(a)+', '+time(a);return day(a)+', '+time(a)}
 const zone=(d:Date,timeZoneName:'short'|'longOffset'='short')=>parts(d,{timeZoneName,hour:'numeric'}).timeZoneName
 const b=until?new Date(until):null,startZone=zone(a),endZone=b?zone(b):startZone
 // Like getTimezoneOffset(), but in the requested zone, independent of the server's own clock.
 const offset=(ms:number)=>{
  const x=parts(new Date(ms),{year:'numeric',month:'numeric',day:'numeric',hour:'numeric',hourCycle:'h23',minute:'numeric'})
  return Math.floor(ms/60000)-Date.UTC(+x.year,+x.month-1,+x.day,+x.hour,+x.minute)/60000
 }
 const clockChange=(start:number,end:number)=>{
  const here=offset(start)
  if(here!==offset(end))return true
  // Test whether a nearby offset also maps to either wall time. The change needn't be a whole hour.
  const repeated=(t:number)=>[t-864e5,t+864e5].some(ms=>{
   const other=offset(ms)
   return other!==here&&offset(t+(other-here)*60000)===other
  })
  return repeated(start)||repeated(end)
 }
 const separate=b&&(startZone!==endZone||timeZone!=='UTC'&&clockChange(a.getTime(),b.getTime()))
 const clock=(d:Date,z:string)=>{
  if(!separate)return time(d)
  const label=z.startsWith('GMT')?z:z+'\u00a0('+zone(d,'longOffset').replace(/^GMT/,'UTC')+')'
  return time(d).replace(' ','\u00a0')+'\u00a0'+label.replace('-','−')
 }
 const first=day(a)
 let text=first+', '+clock(a,startZone)
 if(b){const last=day(b);text+=' – '+(first===last?'':last+', ')+clock(b,endZone)}
 return separate?text:text+' '+startZone
}
export function when(at:unknown,until?:unknown,show:Show='time') {
 if(typeof at!=='string'||!Number.isFinite(Date.parse(at)))return e(at)
 const end=typeof until==='string'&&Number.isFinite(Date.parse(until))?until:undefined
 return `<time datetime="${e(at)}" title="${e(end?`${at} – ${end}`:at)}" data-at="${e(at)}"${end?` data-until="${e(end)}"`:''} data-show="${show}">${e(stamp(at,end,show,'UTC',new Date()))}</time>`
}
// The same formats as stamp(), in the browser's timezone. Plain source (not stamp.toString()): bundlers may wrap functions.
export const LOCAL_TIMES="(()=>{const now=new Date(),parts=(d,o)=>Object.fromEntries(new Intl.DateTimeFormat('en-US',o).formatToParts(d).map(x=>[x.type,x.value])),day=d=>{const x=parts(d,{day:'numeric',month:'short'});return x.month+' '+x.day},year=d=>parts(d,{year:'numeric'}).year,time=d=>{const x=parts(d,{hour:'numeric',minute:'2-digit',hour12:true});return x.hour+':'+x.minute+' '+String(x.dayPeriod).toLowerCase()};"
 +"const offset=ms=>new Date(ms).getTimezoneOffset(),clockChange=(start,end)=>{const here=offset(start);if(here!==offset(end))return true;"
 +"const repeated=t=>[t-864e5,t+864e5].some(ms=>{const other=offset(ms);return other!==here&&offset(t+(other-here)*60000)===other});return repeated(start)||repeated(end)};"
 +"for(const el of document.querySelectorAll('[data-at]')){const a=new Date(el.dataset.at),u=el.dataset.until,show=el.dataset.show;let text;"
 +"if(show==='date-year')text=day(a)+', '+year(a);else if(show==='date')text=day(a);else if(show==='clock')text=time(a);"
 +"else if(show==='today')text=parts(a,{weekday:'short'}).weekday+' '+day(a)+', '+year(a)+' · '+time(a);"
 +"else if(show==='visit'){const x=parts(a,"+JSON.stringify(visitOptions)+");"
 +"const offset=x.timeZoneName.replace(/^GMT/,'UTC').replace('-','−');"
 +"text=x.weekday+' '+x.month+' '+x.day+', '+x.year+' · '+x.hour+':'+x.minute+'\u00a0'+x.dayPeriod.toLowerCase()+' '+offset}"
 +"else if(show==='short'||show==='card'){const wd=parts(a,{weekday:'short'}).weekday;text=day(a)===day(now)&&year(a)===year(now)?time(a):show==='card'?wd+' '+day(a):Math.abs(a-now)<6*864e5?wd+' '+day(a)+', '+time(a):day(a)+', '+time(a)}"
 +"else{const zone=(d,timeZoneName='short')=>parts(d,{timeZoneName,hour:'numeric'}).timeZoneName,b=u?new Date(u):null,startZone=zone(a),endZone=b?zone(b):startZone;"
 +"const separate=b&&(startZone!==endZone||clockChange(a.getTime(),b.getTime())),clock=(d,z)=>{if(!separate)return time(d);"
 +"const label=z.startsWith('GMT')?z:z+'\u00a0('+zone(d,'longOffset').replace(/^GMT/,'UTC')+')';return time(d).replace(' ','\u00a0')+'\u00a0'+label.replace('-','−')};"
 +"const first=day(a);text=first+', '+clock(a,startZone);"
 +"if(b){const last=day(b);text+=' – '+(first===last?'':last+', ')+clock(b,endZone)}if(!separate)text+=' '+startZone}"
 +"el.textContent=text}})()"
