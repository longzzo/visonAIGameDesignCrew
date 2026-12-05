import {parseLayerRecords} from "../../shared/psd-records.mjs";

async function hash(data){
 const digest=await crypto.subtle.digest("SHA-256",data);
 return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
}

self.onmessage=async ({data:file})=>{
 try{
  if(file.size>128*1024*1024)throw Error();
  const data=new Uint8Array(await file.arrayBuffer());
  const result=parseLayerRecords(data);
  if(result.state!=="parsed")throw Error();
  const sha256=await hash(data);
  const layers=[];
  for(const {record,payload,...item} of result.layers){
    const bytes=new Uint8Array(record.length+payload.length);
    bytes.set(record);bytes.set(payload,record.length);
    layers.push({...item,hash:await hash(bytes)});
  }
  self.postMessage({name:file.name,bytes:data.length,sha256,psd:{...result,layers}});
 }catch{self.postMessage(null)}
};
