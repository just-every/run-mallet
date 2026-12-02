import {e,box,linkRow,join,when,person,type Names} from './common'
import {edition} from '../profile'
type Clash={href?:string,jobId:string,title:string,bayId:string,technicianId:string,startAt:string,endAt:string,resources:string[]}
const registerResource:Record<string,string>={bay:'resource',technician:'assignee'}
// A refused booking or dispatch change: the visits it overlaps, each linked, and the way back to what was being entered.
export function conflictPage(clashes:Clash[],names:Names,back:{href:string,label:string}) {
 const shared=(c:Clash)=>`Same ${(edition.registerHome?c.resources.map(resource=>registerResource[resource]??resource):c.resources).join(' and ')}`
 const assignee=edition.registerHome?'assignee':'technician'
 const home=edition.registerHome?`Return to ${edition.copy.register}`:'Return to the board'
 return box('That time is already booked',`<p role="alert">Nothing was saved. The chosen capacity is unavailable or lacks the required qualification. Choose another time, resource or ${assignee}.</p><ul class="list">${clashes.map(c=>linkRow(c.href??`/app/jobs/${c.jobId}`,c.title,`${when(c.startAt,c.endAt)} · ${join(c.bayId,person(names,c.technicianId))} · ${e(shared(c))}`)).join('')}</ul><p class="card-foot"><a href="${e(back.href)}">${e(back.label)}</a> · <a href="/app">${e(home)}</a></p>`)
}
