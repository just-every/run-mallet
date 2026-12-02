import {fail} from '../model'
import {shopCalendarDays} from '../promise-zone'

const DAY=86_400_000
const date=(ms:number)=>new Date(ms).toISOString().slice(0,10)
const midnight=(day:string)=>Date.parse(day+'T00:00:00Z')
export const shiftShopDay=(day:string,days:number)=>date(midnight(day)+days*DAY)

export function currentShopWeek(at:string|number,timeZone:string) {
 const local=midnight(shopCalendarDays(timeZone)(at))
 const daysSinceMonday=(new Date(local).getUTCDay()+6)%7
 return date(local-daysSinceMonday*DAY)
}

export function shopWeek(from:string,timeZone:string) {
 const start=midnight(from)
 if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!Number.isFinite(start)||date(start)!==from||new Date(start).getUTCDay()!==1)
  fail('INPUT','Choose a Monday as the start of the shop week.',null,400)
 const localDay=shopCalendarDays(timeZone)
 // Find the first instant of the local day, even when clocks move at midnight.
 const boundary=(wall:number)=>{
  const day=date(wall)
  let before=wall-2*DAY,after=wall+2*DAY
  while(after-before>1){
   const middle=Math.floor((before+after)/2)
   if(localDay(middle)<day)before=middle
   else after=middle
  }
  return after
 }
 return {from,to:date(start+6*DAY),timeZone,startMs:boundary(start),endMs:boundary(start+7*DAY)}
}
