import {useRef,useState} from "react";
import {createPortal} from "react-dom";
type Item={id:string;name:string;edit:boolean;expires:number;lastSaved:number};

export function DocumentInvites({project,file}:{project:string;file:string}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [items,setItems]=useState<Item[]>([]);
  const [busy,setBusy]=useState(false);
  const [name,setName]=useState("");
  const [edit,setEdit]=useState(false);
  const [url,setUrl]=useState("");
  const [notice,setNotice]=useState("");
  async function run(action:string,id?:string){
    setBusy(true);setNotice("");setUrl("");
    try{
      const r=await fetch("/api/document-invites",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({project,file,action,id,name,edit})});
      if(!r.ok)throw Error();
      const data=await r.json();
      setItems(data.items);setUrl(data.url||"");
      if(action==="create")setEdit(false);
    }catch{setNotice("소유자 PC에서 파일 저장 여부와 공유 서버 설정을 확인하세요.")}
    finally{setBusy(false)}
  }
  return <>
    <button className="btn tiny" disabled={busy} onClick={()=>{setEdit(false);dialog.current?.showModal();void run("list")}}>문서 초대</button>
    {createPortal(<dialog ref={dialog} aria-label="문서 초대">
      <h3>{project} · {file}</h3>
      <p>이 파일의 저장본만 공유합니다. 주소를 가진 누구나 1시간 동안 접근할 수 있습니다.<br/>앱 재시작 또는 철회로 접근이 끝납니다. 이름은 본인 인증에 쓰이지 않습니다.</p>
      <label>팀원 표시 이름 <input maxLength={40} value={name} onChange={e=>setName(e.target.value)}/></label>
      <label><input type="checkbox" checked={edit} onChange={e=>setEdit(e.target.checked)}/>편집 허용</label>
      <button disabled={busy||!name.trim()} onClick={()=>run("create")}>초대 만들기</button>
      {url&&<p>{url.startsWith("https:")?"사내 HTTPS 주소 · 접속 가능 여부를 확인하세요.":"이 PC 전용 · 다른 PC에는 사내 HTTPS 연결 설정이 필요합니다."}<br/>
        <input readOnly aria-label="초대 주소" value={url} onFocus={e=>e.target.select()}/>
        <button onClick={async()=>{try{await navigator.clipboard.writeText(url);setNotice("주소를 복사했습니다.")}catch{setNotice("주소를 선택해 복사하세요.")}}}>주소 복사</button></p>}
      <p role="status">{notice}</p>
      {items.map(i=><p key={i.id}>{i.name} · {i.edit?"편집":"열람"} · {new Date(i.expires).toLocaleTimeString()} 만료
        {i.lastSaved>0&&" · 마지막 저장 "+new Date(i.lastSaved).toLocaleTimeString()}
        <button disabled={busy} onClick={()=>run("revoke",i.id)}>철회</button></p>)}
      <button disabled={busy} onClick={()=>run("list")}>목록 새로고침</button>
      <button onClick={()=>dialog.current?.close()}>닫기</button>
    </dialog>,document.body)}
  </>;
}
