import PsdWorker from "../lib/psd-worker.mjs?worker&inline";
import {useEffect,useRef,useState} from "react";
import type {PsdSource} from "../lib/psd-review";
import {PsdReview} from "./PsdReview";

function Picker({label,source,attached,set}:{label:string;source?:PsdSource;attached?:PsdSource;set:(s?:PsdSource)=>void}){
 const active=useRef<Worker>();
 const [message,notice]=useState("");
 function stop(){active.current?.terminate();active.current=undefined}
 useEffect(()=>stop,[]);
 function reset(){stop();notice("");set(undefined)}
 function open(file:File){
   reset();
   if(!/\.psd$/i.test(file.name)||file.size>128*1024*1024){notice("128 MiB 이하 PSD를 선택하세요.");return}
   const fail=()=>{stop();notice("구조 미확인 · 파일 형식과 메모리 여유를 확인하세요.")};
   try{
     const worker=new PsdWorker();
     active.current=worker;
     notice(file.name+" 검사 중…");
     worker.onerror=()=>{if(worker===active.current)fail()};
     worker.onmessage=({data})=>{
       if(worker!==active.current)return;
       if(!data)return fail();
       set(data);stop();notice("");
     };
     worker.postMessage(file);
   }catch{fail()}
 }
 return <section>
   <label>{label} <input type="file" accept=".psd" aria-label={label} onChange={e=>{
     const file=e.target.files?.[0];e.target.value="";if(file)open(file);
   }}/></label>
   {(message||source)&&<button type="button" className="btn tiny" onClick={reset}>선택 해제</button>}
   <p role="status">{message}</p>
   {source&&<p className="break-all">{source.name} · {source.bytes.toLocaleString()}바이트 ·
     {attached?.psd?(attached.sha256===source.sha256?"첨부본과 일치":"첨부본과 다른 파일"):"첨부 PSD 없음"}<br/>SHA-256 · {source.sha256}</p>}
 </section>;
}
export function LocalPsdReview({raster,attached,reference}:{raster:{width:number;height:number};attached?:PsdSource;reference?:PsdSource}){
 const [before,setBefore]=useState<PsdSource>();
 const [after,setAfter]=useState<PsdSource>();
 return <details className="rounded-lg border p-3" aria-label="내 PC의 PSD 비교">
   <summary>내 PC의 PSD 비교 · 파일당 최대 128 MiB</summary>
   <p>일반 8비트 PSD를 이 화면에서만 검사합니다. 파일을 업로드하거나 대장에 첨부하지 않습니다. 시안을 바꾸면 결과가 사라집니다.</p>
   <Picker label="기준 PSD" source={before} set={setBefore} attached={reference}/>
   <Picker label="수정 PSD" source={after} set={setAfter} attached={attached}/>
   {after&&<PsdReview raster={raster} before={before} after={after}/>}
 </details>;
}
