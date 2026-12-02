import {rows,type State} from './model'
export const DEFAULT_SHOP_ZONE='America/New_York'
export const promiseZoneSettings=(s:State)=>rows(s,'promiseSettings')[0]
export const shopTimeZone=(s:State,fallback=DEFAULT_SHOP_ZONE)=>promiseZoneSettings(s)?.timeZone??fallback
export function shopCalendarDays(timeZone:string) {
 const formatter=new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'})
 return (at:string|number)=>{
  const parts=Object.fromEntries(formatter.formatToParts(new Date(at)).map(p=>[p.type,p.value]))
  return `${parts.year.padStart(4,'0')}-${parts.month}-${parts.day}`
 }
}
export function shopTime(at:string,timeZone:string):string {
 return new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}).format(new Date(at))+` (${timeZone})`
}
