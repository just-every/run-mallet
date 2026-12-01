import type {Bindings} from '../auth.server'
import type {Authority} from './auth'
import {load,rows,fail,text} from './model'
import {profile} from './profile'
/** Native calendar entries resolve staff here; historical free-text repairs keep their existing boundary. */
export async function calendarAuthority(env:Bindings,command:string,input:any,authority:Authority){
 const booking=command==='job.book'?profile.visitBooking:undefined
 const bay=booking?text(input.bayId,booking.resourceLabel,100):undefined
 const configuredBay=booking?.resources.includes(bay??'')??false
 if(booking&&!configuredBay&&!rows(await load(env.DB),'calendarResource').some(resource=>resource.kind==='bay'&&resource.id===bay))
  fail('INPUT',`Choose a listed ${booking.resourceLabel.toLowerCase()} or a registered calendar bay.`,null,400)
 let technicianId=input.technicianId
 if(command==='dispatch.approve')technicianId=rows(await load(env.DB),'proposal').find(p=>p.id===input.proposalId)?.plan.technicianId
 if(!technicianId&&!configuredBay)return authority
 if(booking&&configuredBay)technicianId=text(technicianId,booking.assigneeLabel,100)
 const native=await env.DB.prepare('SELECT id,status FROM oa_operators WHERE id=?').bind(technicianId).first<{id:string,status:string}>()
 const mustResolve=configuredBay||command==='calendar.seriesCreate'||command==='calendar.technicianSave'||command==='calendar.absenceSave'
 if(mustResolve&&!native)fail('INPUT','Choose a native staff member.',null,400)
 const needsActive=['job.book','dispatch.approve','calendar.seriesCreate'].includes(command)||command==='calendar.technicianSave'&&input.active===true
 if(!needsActive||!native)return authority
 if(native.status!=='active')fail('BOOKING_CAPACITY','That staff member is no longer active.')
 return {sql:'('+authority.sql+") AND EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND status='active')",params:[...authority.params,technicianId]}
}
