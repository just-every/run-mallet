import {counterPrintFor,formatsFor,partLabelPath,printFormats,printPath,type CounterPrint,type PrintSubject} from '../counter-print'
import type {Row,State} from '../model'
import {code128} from './code128'
import {badge,box,e,field,form,select} from './common'

const printStatus={pending:'Pending',failed:'Print failed',printed:'Printed'} as const
const statusBadge=(status:CounterPrint['status'])=>badge(printStatus[status],status==='failed'?'red':status==='printed'?'green':'amber')
const scanLink='<a href="/app/scan-label">Scan a Mallet label</a>'

function startPrint(subject:PrintSubject,subjectId:string,button:string,job?:CounterPrint){
 const formats=formatsFor(subject)
 const formatField=formats.length===1?'':select('Printer and paper size','format',formats.map(format=>[format,printFormats[format]]),job?.format)
 return form('counterPrint.start',formatField,button,{
  subject,subjectId,...(job?{version:job.version}:{}),...(formats.length===1?{format:formats[0]}:{})
 })
}

function printEntry(s:State,subject:PrintSubject,id:string,button:string){
 const job=counterPrintFor(s,subject,id)
 return job?`<p>${statusBadge(job.status)} · <a href="${e(printPath(job))}">Open print job</a></p>`:startPrint(subject,id,button)
}

export const repairLabelPanel=(s:State,id:string)=>box('Repair label',`<p>${scanLink}</p>${printEntry(s,'job',id,'Prepare repair label')}`)
export const starReceiptPanel=(s:State,id:string)=>printEntry(s,'handover',id,'Prepare Star receipt')

export function partLabelPanel(s:State,items:Row[],selected?:Row){
 const picker=items.length?`<form method="get" action="/app/inventory#part-labels">${select('Part SKU','part',items.map(item=>[item.id,item.sku+' · '+item.name]),selected?.id)}<button>Open part label</button></form>`:'<p>Register a part to prepare its label.</p>'
 const part=selected?`<h3>${e(selected.sku)} · ${e(selected.name)}</h3><p>Registered part barcode ${e(selected.barcode)}</p>${printEntry(s,'stockItem',selected.id,'Prepare part label')}`:''
 return box('Part labels',`<p>${scanLink}</p>${picker}${part}`,{id:'part-labels'})
}

export function scanLabelPage(message=''){
 return box('Find a repair or part',`${message?`<p role="alert">${e(message)}</p>`:''}<p>Focus the barcode field and scan a Mallet label with a keyboard-style scanner set to send Enter. You can also type the digits.</p><form method="get" action="/app/scan-label">${field('Label barcode','code','text','','required maxlength="32" inputmode="numeric" autocomplete="off" autofocus')}<button>Find label</button></form>`)
}

export const COUNTER_PRINT_SCRIPT=`document.getElementById('counter-print-button')?.addEventListener('click',()=>{
 try{window.print()}catch{document.getElementById('counter-print-error').hidden=false}
})`

export function counterPrintPage(job:CounterPrint,source:Row,receipt=''){
 const isPart=job.subject==='stockItem',isReceipt=job.subject==='handover',pending=job.status==='pending'
 const back=isPart?partLabelPath(source.id):`/app/jobs/${encodeURIComponent(isReceipt?source.jobId:source.id)}${isReceipt?'/return':''}`
 const mark=job.attempt>1?'<strong class="counter-reprint">REPRINT</strong>':''
 const printDocument=isReceipt?mark+receipt:`<div class="counter-label-name">${mark}<strong>${e(isPart?source.sku:source.title)}</strong></div>
  <p class="counter-label-detail">${e(isPart?source.name:source.asset.identifier)}</p>${code128(job.code!)}<p class="counter-label-code">${e(job.code)}</p>`
 const printInstructions=isReceipt?'Choose the Star printer and its 80 mm roll.':'Choose the printer and the matching label stock.'
 const outcome=(status:'printed'|'failed',label:string)=>form('counterPrint.outcome','',label,{printId:job.id,version:job.version,status})
 const controls=pending?`<p>${printInstructions} Use actual size (100%) and turn off browser headers and footers.</p>
  <p><button id="counter-print-button" type="button">Print ${isReceipt?'receipt':'label'}</button></p>
  <p id="counter-print-error" role="alert" hidden>The print dialog could not open. Mark the attempt failed, then retry.</p>
  <p>Check the printer output, then record the result.</p>
  ${outcome('printed','Confirm printed')}${outcome('failed','Mark print failed')}`:
  startPrint(job.subject,job.subjectId,job.status==='failed'?'Retry print':'Prepare reprint',job)
 const previous=job.previousAttempts??[]
 const history=previous.length?`<details><summary>Previous print attempts</summary><ol start="${job.attempt-previous.length}">${previous.map(attempt=>`<li>${e(printFormats[attempt.format])} · ${statusBadge(attempt.status)}</li>`).join('')}</ol></details>`:''
 return `<div class="counter-print-controls">${box(printFormats[job.format],`<p>${statusBadge(job.status)} · Attempt ${e(job.attempt)}</p>${controls}${history}<p><a href="${e(back)}">Back to ${isPart?'part':isReceipt?'handover':'repair'}</a> · ${scanLink}</p>`)}</div>
  <article class="counter-paper counter-${job.format}${pending?'':' counter-closed'}" aria-label="Print preview">${printDocument}</article>`
}
