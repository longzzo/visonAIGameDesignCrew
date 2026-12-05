import { useRef, useState } from "react";

const verbs = { claim:"배정", transfer:"인계", renew:"시간 재설정", release:"배정 해제" };
type Action = keyof typeof verbs;
type Change = { action:Action; person:string; stamp:string|null; at:number; until:number };
type Snapshot = { scene:string; scenes:string[]; reserved:string[]; root:string; active:boolean; stamp:string|null;
  row?: Change & {revision:string; history:Change[]} };
const when = (time:number)=>new Date(time).toLocaleString("ko-KR");
export function SceneOwner(){
  const modal=useRef<HTMLDialogElement>(null);
  const [path,setPath]=useState("");
  const [info,setInfo]=useState<Snapshot>();
  const [busy,setBusy]=useState(false);
  const [name,setName]=useState("");
  const [hours,setHours]=useState(4);
  const [reviewed,review]=useState(false);
  const [error,setError]=useState("");
  const [pending,confirm]=useState<Action>();
  const changed=info?.active && info.row?.stamp!==info.stamp;
  async function run(action:Action|"read",scene=info?.scene){
    setBusy(true); setError(""); confirm(undefined);
    try{
      const r=await fetch("/api/scene-owner",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,scene,workdir:path.trim(),person:name,hours,reviewed,
          revision:info?.row?.revision??null,stamp:info?.stamp})});
      const data=await r.json();
      if(!r.ok) throw Error(data.error||"작업 PC에서 다시 열어 주세요.");
      setInfo(data);setPath(data.root);setName("");review(false);
    }catch(e){setError(e instanceof Error?e.message:"연결 실패");}
    finally{setBusy(false);}
  }
  return <>
    <button className="btn small" disabled={busy} onClick={()=>{
      confirm(undefined); modal.current?.showModal(); if(path) void run("read");
    }}>Unity 씬 담당</button>
    <dialog ref={modal} className="dialog-input" aria-label="Unity 씬 담당" onKeyDown={e=>e.stopPropagation()}>
      <div className="dialog-box">
        <strong className="dialog-title">Unity 씬 담당</strong>
        <span>이 PC의 같은 사용자 계정에서 배정을 공유합니다. 이름은 인증 수단이 아닙니다. 담당자가 있으면 이 프로젝트의 자동 쓰기 작업이 제한됩니다. Unity에서 직접 저장하거나 다른 PC에서 편집하는 것은 막지 않습니다.</span>
        <label htmlFor="scene-root">Unity 프로젝트 폴더</label>
        <input id="scene-root" className="dialog-input" value={path} disabled={busy} onChange={e=>{
          setPath(e.target.value);setInfo(undefined);confirm(undefined);setError("");
        }}/>
        <button className="btn" disabled={busy||!path.trim()} onClick={()=>void run("read")}>{busy?"확인 중…":"씬 새로 읽기"}</button>
        {error&&<strong role="alert">{error}</strong>}
        {info&&<>
          <select className="dialog-input" aria-label="씬 선택" disabled={busy} value={info.scene} onChange={e=>void run("read",e.target.value)}>
            {info.scenes.map(s=><option value={s} key={s}>{info.reserved.includes(s)?"[배정] ":""}{s}</option>)}
          </select>
          <strong role="status">{info.active&&info.row? info.row.person+" · "+when(info.row.until)+"까지":info.row?.until?"시간 만료":"미배정"}</strong>
          <span>{info.stamp?"파일 확인값 "+info.stamp.slice(0,12):"씬 파일 없음 · 배정 해제만 가능"}</span>
          {changed&&<label><input type="checkbox" disabled={busy||!!pending} checked={reviewed} onChange={e=>review(e.target.checked)}/> 마지막 배정 이후 파일 변경·삭제를 확인했습니다.</label>}
          <label htmlFor="scene-person">새 담당자</label>
          <input className="dialog-input" id="scene-person" disabled={busy||!!pending} maxLength={60} value={name} onChange={e=>setName(e.target.value)}/>
          <select className="dialog-input" aria-label="담당 시간" disabled={busy||!!pending} value={hours} onChange={e=>setHours(Number(e.target.value))}>
            {[1,4,8,24].map(h=><option key={h} value={h}>지금부터 {h}시간</option>)}
          </select>
          {pending?<div>
            <p>{info.row?.person}{pending==="transfer"?" → "+name:""} · {verbs[pending]}할까요?</p>
            <button className="btn" onClick={()=>confirm(undefined)}>취소</button>{" "}
            <button className="btn primary" onClick={()=>void run(pending)}>{verbs[pending]} 확인</button>
          </div>:<div>{((info.active?["transfer","renew","release"]:["claim"]) as Action[]).map(a=>
            <button className="btn" key={a} disabled={busy||!!error||(changed&&!reviewed)||(!info.stamp&&a!=="release")||
              ((a==="claim"||a==="transfer")&&!name.trim())} onClick={()=>a==="claim"?void run(a):confirm(a)}>{verbs[a]}</button>)}</div>}
          {!!info.row&&<details><summary>최근 기록 {info.row.history.length}건</summary>{info.row.history.map((x,i)=>
            <p key={i}>{when(x.at)} · {verbs[x.action]} · {x.person} · {x.stamp?.slice(0,12)||"파일 없음"}</p>)}</details>}
        </>}
        <button className="btn" onClick={()=>modal.current?.close()}>닫기</button>
      </div>
    </dialog>
  </>;
}
