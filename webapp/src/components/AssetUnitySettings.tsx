import {useEffect,useRef,useState} from "react";
import type {AssetRecord} from "../../server/asset-store.mjs";

import {unitySizeSummary} from "../lib/asset-review-report";

type Preview = {previewHash:string;file:{workdir:string;imagePath:string;metaHash:string;sourceWidth:number;sourceHeight:number};profile:Record<string,unknown>;current:Record<string,unknown> & {width:number;height:number}};
const names:Record<string,string>={ui:"UI·아이콘 Sprite",pixel:"도트 Sprite",texture:"일반 컬러 Texture"};
function spriteSize(width:number,height:number,density:number) {
  const format=(value:number)=>value.toLocaleString("ko-KR",{maximumSignificantDigits:5});
  return `${format(width/density)} × ${format(height/density)} 유닛`;
}
type FileCheck = {workdir:string; imagePath?:string; meshPath?:string; sha256:string; guid:string; metaHash:string};
function UnityFileCheck({project,id,revision,workdir,mesh=false}:{project:string;id:string;revision:number;workdir:string;mesh?:boolean}) {
  const [file,setFile]=useState<FileCheck|null>(null);
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  async function inspect() {
    setBusy(true);
    setFile(null);
    setMessage("파일을 대조하고 있습니다.");
    try {
      const response=await fetch(`/api/asset-pipeline?project=${encodeURIComponent(project)}`,{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action:mesh?"unity-mesh-inspect":"unity-file-inspect",id,revision,workdir})
      });
      const result=await response.json();
      if(!response.ok||!result.ok)throw new Error(result.error||"파일 대조에 실패했습니다.");
      setFile(result.file);
      setMessage((mesh?"승인 OBJ와 전송 명세가":"승인 이미지와 전송 명세가")+" 일치하며 Unity 메타 파일에서 GUID를 확인했습니다. Editor 로딩과 장면 표시는 별도 확인이 필요합니다.");
    }catch(error){setMessage(error instanceof Error?error.message:"파일 대조에 실패했습니다.");}
    finally{setBusy(false);}
  }
  return <div>
    <button className="btn" disabled={busy||!workdir.trim()} onClick={()=>void inspect()}>{mesh?"승인 OBJ·Unity 메타 대조":"복사한 파일·Unity 메타 대조"}</button>
    <p role="status">{message}</p>
    {file&&<details><summary>대조한 경로와 식별값</summary>
      <p>{file.workdir} / {file.meshPath ?? file.imagePath}</p><p>Unity GUID · {file.guid}</p>
      <p>{mesh?"OBJ":"이미지"} SHA-256 · {file.sha256}</p><p>메타 SHA-256 · {file.metaHash}</p>
    </details>}
  </div>;
}
export function AssetUnitySettings({project,record,workdir,onSaved,onBusy}:{project:string;record:AssetRecord;workdir:string;onSaved:(value:AssetRecord)=>void;onBusy:(value:boolean)=>void}) {
  const [profile,setProfile]=useState(record.spec.kind==="texture"?"texture":"ui");
  const [preview,setPreview]=useState<Preview|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
  const [density,setDensity]=useState("100");
  const pixelsPerUnit=profile==="texture"?100:Number(density);
  const validDensity=Number.isSafeInteger(pixelsPerUnit)&&pixelsPerUnit>=1&&pixelsPerUnit<=8192;
  const approvedImage=record.candidates.find(image=>image.id===record.approval?.candidateId);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  useEffect(()=>{setPreview(null);setConfirmed(false);},[workdir,record.revision,profile,pixelsPerUnit]);
  const run=async(apply:boolean)=>{
    if(busy||!workdir.trim()||!validDensity||apply&&(!preview||!confirmed))return;
    setBusy(true);onBusy(true);setMessage("");
    try {
      const response=await fetch(`/api/asset-pipeline?project=${encodeURIComponent(project)}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:apply?"unity-settings-apply":"unity-settings-preview",id:record.id,revision:record.revision,workdir,profile,pixelsPerUnit,confirmed,previewHash:preview?.previewHash})});
      const result=await response.json();if(!response.ok||!result.ok)throw new Error(result.error||"Unity 설정 확인 실패");
      if(!alive.current)return;
      if(apply){onSaved(result.record);setPreview(null);setConfirmed(false);setMessage("Unity에서 설정값과 이미지 로딩을 확인했습니다. 장면 적용·화면 검토는 별도입니다.");}
      else{setPreview(result.preview);setConfirmed(false);}
    }catch(error){if(alive.current){setPreview(null);setConfirmed(false);setMessage(error instanceof Error?error.message:"설정 처리 실패");}}
    finally{if(alive.current){setBusy(false);onBusy(false);}}
  };
  return <details><summary>Unity Sprite·Texture 설정과 실제 로딩 확인</summary>
    <p>파일 대조는 Unity가 만든 메타 파일이 있으면 Editor를 닫은 뒤에도 가능합니다.</p>
    <UnityFileCheck key={JSON.stringify([project,record.id,record.revision,workdir])} project={project} id={record.id} revision={record.revision} workdir={workdir}/>
    {record.transfers?.some(entry=>entry.meshPath)&&<UnityFileCheck key={JSON.stringify(["mesh",project,record.id,record.revision,workdir])}
      project={project} id={record.id} revision={record.revision} workdir={workdir} mesh/>}
    <p>가져오기 설정과 로딩을 확인하려면 해당 Unity Editor와 Coplay를 연결하세요. 조회는 앱의 고정 검사 코드를 사용하며 AI 호출은 없습니다.</p>
    <label>가져오기 용도<select className="knowledge-title" aria-label="Unity 이미지 용도" disabled={busy} value={profile} onChange={event=>setProfile(event.target.value)}>{Object.entries(names).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></label>
    {profile!=="texture"&&<label>Sprite 픽셀/유닛<input type="number" min={1} max={8192} step={1} value={density} disabled={busy} aria-invalid={!validDensity} onChange={event=>setDensity(event.target.value)} /></label>}
    {profile!=="texture"&&validDensity&&approvedImage&&<p role="status">예상 Sprite 크기 · {spriteSize(approvedImage.raster.width,approvedImage.raster.height,pixelsPerUnit)}
      {" "}(승인 이미지 {approvedImage.raster.width}×{approvedImage.raster.height} 전체, 오브젝트 배율 1 기준)</p>}
    {!validDensity&&<p role="status">1~8192 사이의 정수를 입력하세요.</p>}
    <p>Sprite는 Clamp·밉맵 끔. 도트는 Point 필터, 나머지는 Bilinear입니다. 일반 컬러 Texture는 Repeat·밉맵 켬입니다. 원본 크기·무압축·sRGB를 사용하며 노멀맵/스프라이트 시트 자동 분할은 포함하지 않습니다.</p>
    <button className="btn" disabled={busy||!workdir.trim()||!validDensity} onClick={()=>void run(false)}>현재 Unity 설정·변경안 조회</button>
    {preview&&<><p>{preview.file.workdir} / {preview.file.imagePath}</p><p>원본 {preview.file.sourceWidth}×{preview.file.sourceHeight} · 현재 Unity 로딩 {preview.current.width}×{preview.current.height}</p><div className="knowledge-grid"><div>현재 설정<pre className="ds-result">{JSON.stringify(preview.current,null,2)}</pre></div><div>적용할 설정<pre className="ds-result">{JSON.stringify(preview.profile,null,2)}</pre></div></div>
      {profile!=="texture"&&preview.current.spriteLoaded===true&&preview.current.spriteImportMode==="Single"&&typeof preview.current.spritePixelsPerUnit==="number"&&preview.current.spritePixelsPerUnit>0&&<p>전체 이미지 기준 크기 · 현재 {spriteSize(preview.current.width,preview.current.height,preview.current.spritePixelsPerUnit)} → 적용 예상 {spriteSize(preview.file.sourceWidth,preview.file.sourceHeight,pixelsPerUnit)}</p>}
      <label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} />이 이미지의 Unity 가져오기 설정 변경과 재가져오기에 동의합니다. 원본·장면은 변경하지 않습니다.</label>
      <button className="btn primary" disabled={busy||!confirmed} onClick={()=>void run(true)}>설정 적용 후 실제 로딩 확인</button></>}
    {message&&<p role="status">{message}</p>}
    <p className="dim">연결 끊김·시간 초과로 대상 잠금이 남으면 MCP 도구 서버의 불명 작업 복구에서 Unity 작업 종료를 확인하세요. 재시도 전에 현재 설정을 다시 조회합니다.</p>
    {record.unitySettings?.map(item=><p key={item.id}>{new Date(item.at).toLocaleString("ko-KR")} · {names[item.profile.name]||item.profile.name} · {item.imagePath} · {item.observed.spriteLoaded?"Sprite 로딩 확인":"Texture 로딩 확인"} · {unitySizeSummary(item)} · 당시 증거이며 현재 상태·장면 적용은 미확인</p>)}
  </details>;
}
