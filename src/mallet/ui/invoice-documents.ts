import {box,e,field,area,form,money,rows,when} from './common'
import {documentHtml,documentRecipient} from '../invoice-documents'
import type {Row} from '../model'
import type {invoiceBalance} from '../payments'

export function balanceLinkPanel(invoice:Row){
 return box('Share repair balance',form('invoice.createBalanceLink',
  '<p>Anyone with this link can see the current balance and recorded payments for this invoice. It expires after seven days. Creating a new link replaces the previous one.</p>'+
  area('In-person payment instructions','instructions','Please bring your invoice number to the shop to pay in person.','required maxlength="1000"'),
  'Create or replace balance link',{invoiceId:invoice.id,version:invoice.version,jobId:invoice.jobId}),{id:'balance-link'})
}

export function balanceLinkCopy(link:{url:string;expiresAt:number},back:string){
 return box('Link ready to share',`<p>Expires ${when(new Date(link.expiresAt).toISOString())}. Share it with the customer.</p>
  ${field('Customer balance link','balanceUrl','url',link.url,'readonly id="balance-url"')}
  <p><button type="button" id="copy-balance-url">Copy balance link</button> <span role="status" id="balance-copy-status"></span></p>
  <p><a href="${e(back)}">Back to invoice</a></p>`)
}

export const BALANCE_COPY_SCRIPT=`document.getElementById('copy-balance-url').addEventListener('click',async()=>{
 const input=document.getElementById('balance-url'),status=document.getElementById('balance-copy-status');
 try{await navigator.clipboard.writeText(input.value);status.textContent='Link copied.'}
 catch{input.focus();input.select();status.textContent='Copy the selected link.'}
})`

export function customerInvoiceBalance(invoice:Row,balance:ReturnType<typeof invoiceBalance>,instructions:string){
 const methods:Record<string,string>={cash:'Cash',check:'Paper check',other:'Shop tender',stripe:'Stripe','customer-credit':'Customer credit'}
 const payments=balance.payments.slice().sort((a,b)=>b.at.localeCompare(a.at)).map(p=>
  `<li class="plain split"><span>${e(methods[p.method]??'Payment')} · ${when(p.at,undefined,'date-year')}</span><strong>${money(p.amountCents)}</strong></li>`).join('')
 return box('Invoice '+invoice.number,`<p class="number">Balance due ${money(balance.outstandingCents)} USD</p>
  <dl><dt>Invoice total</dt><dd>${money(balance.totalCents)}</dd>
  ${balance.creditedCents?'<dt>Invoice credits</dt><dd>'+money(balance.creditedCents)+'</dd>':''}
  <dt>Payments applied after adjustments</dt><dd>${money(balance.paidCents)}</dd></dl>`)+
  box('Recorded payments',payments?`<ul class="list">${payments}</ul>`:'<p>No payments recorded yet.</p>')+
  box('How to pay in person',`<p>${e(instructions).replace(/\r\n?|\n/g,'<br>')}</p>`)
}

export function invoiceDocumentsPage(s:any,invoice:any){
 const docs=rows(s,'invoiceDocument').filter(d=>d.invoiceId===invoice.id).sort((a,b)=>a.sequence-b.sequence),latest=docs.at(-1)
 let to='';try{to=documentRecipient(s,invoice)}catch{}
 return `<p><a href="/app/invoices/${e(invoice.id)}/payment">Collect payment with Stripe</a></p>`+balanceLinkPanel(invoice)+box('Issue customer invoice',`<p>${e(invoice.number)} · ${money(invoice.totals.totalCents)} USD. Original amounts and tax basis stay unchanged. Financial corrections use credit notes.</p>${form('invoice.issue',field('Unique issue reference','reference','text','','required')+area('Reviewed warranty terms','warrantyTerms',latest?.warrantyTerms??'Contact the shop for the applicable warranty terms.','required maxlength="4000"')+(latest?field('Correction reason','reason','text','','required'):'')+'<p>Review the exact invoice and warranty terms before issuing. Issuing creates a permanent copy and sends nothing.</p>','Issue exact invoice copy',{invoiceId:invoice.id,version:invoice.version,confirm:'issue-invoice',...(latest?{corrects:latest.id}:{})})}`)+docs.map(d=>{
 const delivery=rows(s,'invoiceDelivery').find(r=>r.documentId===d.id)
 const label=delivery?delivery.status==='accepted'?'Handed to the mail provider; delivery is not confirmed.':delivery.status==='development'?'Saved in development; not sent.':delivery.status==='failed'?'Mail provider refused the message.':'Delivery is unconfirmed; no automatic retry.':''
 return box(d.number,`<p>Issued ${when(d.at)}${d.corrects?' · Corrects '+e(d.correctsNumber):''}</p><p><a href="/app/invoice-documents/${e(d.id)}/print">Print issued copy</a> · <a href="/api/mallet/invoice-documents/${e(d.id)}.pdf">Download exact PDF</a> · <a href="/api/mallet/invoice-documents/${e(d.id)}.txt">Download exact text</a></p>${documentHtml(d)}${delivery?'<p role="status">'+e(label)+'</p>':to&&d.id===latest?.id?form('invoice.send',`<p>Email to ${e(to)}. Review the private contents and the customer's explicit request before sending. Text delivery is unavailable.</p>${field('Email consent evidence','consentEvidence','text','','required maxlength="2000"')}<label class="check"><input type="checkbox" name="consent" value="yes" required> Customer explicitly requested this invoice by email</label>`,'Email exact invoice copy',{documentId:d.id,version:d.version,to,confirm:'email-invoice',invoiceId:invoice.id}):'<p>Review the current payer address before emailing.</p>'}`)
 }).join('')
}
