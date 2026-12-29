/* Refresh only board projections. Native forms, drafts and the selected repair
   panel keep their original nodes, values and exact approval versions. */
(()=>{
 let board=document.querySelector('#board'),empty=document.querySelector('.empty-board')
 if(!board&&!empty)return
 let version=(board??empty).dataset.boardVersion??null,timer,controller,stopped=false
 const interval=500
 // The server snapshot includes approved revisions and only the viewer's visible intervals.
 // Advance it with monotonic browser time so a device's wall clock cannot skew a repair.
 let sampledAt=performance.now()
 function tick(){
  const sinceSample=performance.now()-sampledAt
  for(const bay of document.querySelectorAll('.bay[data-running-timers]')){
   const elapsed=Number(bay.dataset.elapsedMs)+Number(bay.dataset.runningTimers)*sinceSample
   const minutes=Math.round(elapsed/60000),value=`${Math.floor(minutes/60)}:${String(minutes%60).padStart(2,'0')}`
   const clock=bay.querySelector('[data-clock]'),progress=bay.querySelector('progress')
   if(clock.textContent!==value)clock.textContent=value
   if(progress)progress.value=Math.min(progress.max,elapsed/3600000)
  }
 }
 const ticker=setInterval(tick,1000)
 document.addEventListener('mallet:board-updated',()=>{sampledAt=performance.now();tick()})
 function status(failed){
  let message=document.querySelector('[data-board-live-status]')
  if(!failed){message?.remove();return}
  if(!message){message=document.createElement('p');message.dataset.boardLiveStatus='';message.setAttribute('role','status');message.className='muted';(board??empty).before(message)}
  message.textContent='Board updates unavailable.'
 }
 function activeReference(root){
  const active=document.activeElement
  if(!(active instanceof HTMLElement)||!root.contains(active))return null
  return {element:active,href:active.getAttribute('href'),id:active.id,stage:active.closest('[data-stage]')?.getAttribute('data-stage')}
 }
 function restoreFocus(reference,root){
  if(!reference||reference.element.isConnected)return
  const match=[...root.querySelectorAll('[href],[id]')].find(node=>reference.id?node.id===reference.id:reference.href&&node.getAttribute('href')===reference.href)
  const target=match??(root.matches('.column')?root.querySelector('h2'):root.querySelector(`.column[data-stage="${CSS.escape(reference.stage??'')}"] h2`))
  if(target instanceof HTMLElement){if(!match)target.tabIndex=-1;target.focus({preventScroll:true})}
 }
 function replaceProjection(current,incoming){
  // The current board contains links only. If a native form is added later,
  // keep that subtree intact rather than replacing a user's in-flight input.
  if(current.querySelector('form,input,textarea,select')||incoming.querySelector('form,input,textarea,select'))return false
  const focus=activeReference(current),left=current.scrollLeft,top=current.scrollTop
  current.replaceChildren(...incoming.childNodes)
  current.scrollLeft=left;current.scrollTop=top;restoreFocus(focus,current)
  return true
 }
 async function read(url,signal){
  const response=await fetch(url,{credentials:'same-origin',cache:'no-store',redirect:'error',signal})
  if(!response.ok)throw Error('Board projection unavailable')
  return response
 }
 async function poll(){
  if(stopped||document.visibilityState!=='visible')return
  controller=new AbortController()
  const timeout=setTimeout(()=>controller?.abort(),4000)
  try{
   const revision=await(await read('/api/mallet/board-revision',controller.signal)).json()
   if(!Number.isSafeInteger(revision.version)||revision.version<0)throw Error('Invalid board revision')
   // A reservation can start or end without a new board revision. Compare server times: browser time can stop while
   // the device sleeps, and an open board has to be right when it wakes.
   const bayChange=[...document.querySelectorAll('.bay[data-bay-change-at]')].some(bay=>revision.now>=Number(bay.dataset.bayChangeAt))
   if(String(revision.version)!==version||bayChange){
    const response=await read(location.pathname+location.search,controller.signal),html=new DOMParser().parseFromString(await response.text(),'text/html'),incoming=html.querySelector('#board'),nextEmpty=html.querySelector('.empty-board'),nextVersion=(incoming??nextEmpty)?.dataset.boardVersion
    if((!incoming&&!nextEmpty)||!nextVersion||!Number.isSafeInteger(Number(nextVersion))||Number(nextVersion)<revision.version)throw Error('Board projection changed while reading')
    if(!board){
     if(!incoming){version=nextVersion;empty.dataset.boardVersion=nextVersion;status(false);return}
     // The first repair replaces the existing empty projection, never a staff form.
     const nodes=[...html.querySelectorAll('.main > .bays,.main > .advisor,.main > .board-filters,.main > #board,.main > .bottom')]
     if(!nodes.includes(incoming))throw Error('First board projection unavailable')
     empty.replaceWith(...nodes);empty=null;board=document.querySelector('#board')
     const heading=document.querySelector('.main > .heading'),nextHeading=html.querySelector('.main > .heading');if(heading&&nextHeading)heading.replaceChildren(...nextHeading.childNodes)
     version=nextVersion;board.dataset.boardVersion=nextVersion;document.dispatchEvent(new CustomEvent('mallet:board-updated',{detail:{version:Number(nextVersion)}}));status(false);return
    }
    if(!incoming)throw Error('Board projection unavailable')
    const currentColumns=[...board.children].filter(node=>node.matches('.column[data-stage]')),nextColumns=[...incoming.children].filter(node=>node.matches('.column[data-stage]'))
    if(currentColumns.length!==nextColumns.length||currentColumns.some((node,index)=>node.dataset.stage!==nextColumns[index].dataset.stage))throw Error('Board projection does not match this view')
    const x=scrollX,y=scrollY,left=board.scrollLeft,top=board.scrollTop,boardFocus=activeReference(board)
    let complete=true
    if(nextVersion!==version)for(let index=0;index<currentColumns.length;index++)complete=replaceProjection(currentColumns[index],nextColumns[index])&&complete
    const bays=document.querySelector('.bays'),newBays=html.querySelector('.bays')
    if(bays&&newBays)complete=replaceProjection(bays,newBays)&&complete
    else if(bays&&!newBays){if(bays.querySelector('form,input,textarea,select'))complete=false;else bays.replaceChildren()}
    else if(!bays&&newBays){const anchor=document.querySelector('.advisor,.board-filters')??board;anchor.before(newBays)}
    // Never reconstruct the full page or remove a form when a projection is
    // temporarily missing (for example while an owner changes a filter).
    if(!complete)throw Error('An active form prevents board replacement')
    restoreFocus(boardFocus,board);board.scrollLeft=left;board.scrollTop=top;window.scrollTo(x,y)
    version=nextVersion;board.dataset.boardVersion=nextVersion
    document.dispatchEvent(new CustomEvent('mallet:board-updated',{detail:{version:Number(nextVersion)}}))
   }
   status(false)
  }catch(error){if(!stopped&&document.visibilityState==='visible')status(true)}
  finally{clearTimeout(timeout);controller=null;if(!stopped&&document.visibilityState==='visible')timer=setTimeout(poll,interval)}
 }
 document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(document.visibilityState==='visible'){if(!controller)poll()}else controller?.abort()})
 addEventListener('pagehide',()=>{stopped=true;clearTimeout(timer);clearInterval(ticker);controller?.abort()},{once:true})
 timer=setTimeout(poll,interval)
})()
