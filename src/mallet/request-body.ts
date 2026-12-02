import {HttpError} from './auth'

export async function requestBytes(request:Request,limit=1024*1024) {
 const reader=request.body?.getReader();if(!reader)return new Uint8Array()
 const chunks:Uint8Array[]=[];let length=0
 try {for(;;){const {value,done}=await reader.read();if(done)break;length+=value.length;if(length>limit)throw new HttpError(413,'body_too_large');chunks.push(value)}}finally{await reader.cancel();reader.releaseLock()}
 const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
 return bytes
}

export async function textBody(request:Request,limit=1024*1024) {
 return new TextDecoder('utf-8',{fatal:true}).decode(await requestBytes(request,limit))
}
