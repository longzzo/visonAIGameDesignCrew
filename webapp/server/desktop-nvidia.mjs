import {randomUUID} from "node:crypto";
export function requestDesktopNvidia(read=false){
  const port=process.parentPort;
  if(process.env.VE_DESKTOP!=="1"||!port)return Promise.resolve({saved:false});
  return new Promise(resolve=>{
    const id=randomUUID();
    const finish=data=>{
      port.removeListener("message",receive);
      clearTimeout(timer);
      resolve({saved:data.saved===true,...(read&&data.key?{key:data.key}:{})});
    };
    const receive=({data})=>{if(data?.channel==="ve:nim-key"&&data.id===id)finish(data)};
    const timer=setTimeout(()=>finish({}),read?12000:2500);
    port.on("message",receive);
    try{port.postMessage({channel:"ve:nim-key",id,read})}catch{finish({})}
  });
}
