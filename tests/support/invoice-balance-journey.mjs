import assert from 'node:assert/strict'
import {archive,installation,restore} from '../harness.mjs'
import {creditAccountFixture,creditInvoice} from './refunds-journey.mjs'

export async function invoiceBalanceJourney(h){
 const {account,contact}=await creditAccountFixture(h,'1')
 const {invoice,job}=await creditInvoice(h,account,'1')
 const other=await creditAccountFixture(h,'2')
 const {invoice:otherInvoice}=await creditInvoice(h,other.account,'2')
 const advisor=await h.person('balance-advisor@example.test','admin')
 const technician=await h.person('balance-technician@example.test')
 const input={invoiceId:invoice.id,version:invoice.version,instructions:'Pay at the front desk.\nBring your invoice number <with you>.'}
 const command='invoice.createBalanceLink'
 await h.command(command,input,{as:'',status:401})
 await h.command(command,input,{as:technician.cookie,status:403})
 await h.command(command,input,{headers:{origin:'https://other.example.test'},status:403})
 await h.command(command,{...input,version:input.version-1},{status:409})
 const advisorPage=await h.request('/app/jobs/'+job.id,{as:advisor.cookie})
 assert.match(await advisorPage.text(),/Create or replace balance link/)
 const beforeLink=Date.now(),first=await h.command(command,input,{as:advisor.cookie})
 assert.ok(first.expiresAt>=beforeLink+7*86400000&&first.expiresAt<=Date.now()+7*86400000)
 const path=new URL(first.url).pathname,otherLink=await h.command(command,{...input,invoiceId:otherInvoice.id,version:otherInvoice.version,instructions:'Other invoice private instructions'})
 assert.ok(first.url.startsWith(h.origin+'/balance/'))
 const read=async(path,status=200,method='GET')=>{
  const response=await h.request(path,{as:'',method,headers:{origin:'https://messages.example.test','sec-fetch-site':'cross-site'}})
  assert.equal(response.status,status)
  assert.equal(response.headers.get('cache-control'),'no-store')
  assert.equal(response.headers.get('referrer-policy'),'no-referrer')
  assert.equal(response.headers.get('x-robots-tag'),'noindex, nofollow')
  return response.text()
 }
 let unchanged=await h.state()
 const empty=await read(path)
 assert.match(empty,/Balance due \$5\.41 USD/)
 assert.match(empty,/No payments recorded yet/)
 assert.match(empty,/Pay at the front desk\.<br>Bring your invoice number &lt;with you&gt;\./)
 assert.ok(empty.includes(invoice.number))
 const confidential=['Other invoice private instructions',otherInvoice.number,contact.email,account.name,job.id]
 for(const field of confidential)assert.ok(!empty.includes(field),'Customer page only shows the linked invoice summary')
 assert.equal(await read(path,200,'HEAD'),'')
 await read(path,405,'POST')
 assert.deepEqual(await h.state(),unchanged,'Opening a link leaves records and the ledger revision untouched')

 const payment={invoiceId:invoice.id,version:invoice.version,amountCents:200,method:'cash',reference:'private-cash-reference',evidence:'private cash custody evidence'}
 await h.command('payment.record',payment)
 await h.command('payment.record',{...payment,invoiceId:otherInvoice.id,version:otherInvoice.version,amountCents:100,method:'check',reference:'other-check-reference'})
 unchanged=await h.state()
 const paid=await read(path)
 assert.match(paid,/Balance due \$3\.41 USD/)
 assert.match(paid,/Cash ·/)
 assert.match(paid,/\$2\.00/)
 for(const field of [...confidential,payment.reference,payment.evidence,'Paper check'])assert.ok(!paid.includes(field),'Customer page omits unrelated and private tender details')
 assert.deepEqual(await h.state(),unchanged)

 const mailCount=h.messages.length
 const replacement=await h.command(command,{...input,instructions:'Pay at the service counter.'})
 const replacementPath=new URL(replacement.url).pathname
 assert.ok(replacementPath!==path)
 assert.equal(await read(path,404),await read('/balance/'+'z'.repeat(43),404))
 const current=await read(replacementPath)
 assert.match(current,/Balance due \$3\.41 USD/)
 assert.match(current,/Pay at the service counter/)
 assert.match(await read(new URL(otherLink.url).pathname),/Other invoice private instructions/)
 assert.equal(h.messages.length,mailCount)

 const fresh=await installation()
 try{
  await restore(fresh,await archive(h))
  assert.equal((await fresh.request(replacementPath,{as:''})).status,404,'Customer link authority does not travel with restored invoices')
 }finally{await fresh.close()}
 await h.setClock(new Date(replacement.expiresAt).toISOString())
 assert.equal(await read(replacementPath,404),await read(path,404))
}
