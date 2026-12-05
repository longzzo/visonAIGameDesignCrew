import {useEffect,useRef,useState} from "react";
import type {SharedConversation} from "../../server/handoff-link.mjs";

export function HandoffLinkPanel({project,disabled,onSource,onBusy}:{project:string;disabled:boolean;onSource:(source:SharedConversation["source"])=>void;onBusy:(busy:boolean)=>void}) {
  const [url,setUrl]=useState("");const [consent,setConsent]=useState(false);const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<SharedConversation|null>(null);const [error,setError]=useState("");
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>{controller.current?.abort();},[]);
  const read=async()=>{
    if(disabled||busy||!consent)return;
    const current=new AbortController();controller.current=current;setBusy(true);onBusy(true);setResult(null);setError("");
    try{
      const response=await fetch(`/api/handoffs?project=${encodeURIComponent(project)}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"read-public-link",url,consent}),signal:current.signal});
      const data=await response.json();if(!response.ok||!data.ok)throw new Error(data.error||"공유 링크 조회 실패");
      if(!current.signal.aborted)setResult(data.shared);
    }catch(error){if(!current.signal.aborted)setError(error instanceof Error?error.message:"공유 링크를 읽지 못했습니다.");}
    finally{if(!current.signal.aborted){setBusy(false);onBusy(false);} }
  };
  return <details><summary>공개 공유 링크에서 가져오기</summary>
    <fieldset className="knowledge-form" disabled={disabled||busy}>
      <label>ChatGPT·Claude 공개 공유 주소<input className="onb-key" aria-label="대화 공개 공유 링크" value={url} placeholder="https://chatgpt.com/s/t_…" onChange={event=>{setUrl(event.target.value);setConsent(false);setResult(null);setError("");}} /></label>
      <p>현재 본문 추출을 실증한 형식은 ChatGPT /s/t_…의 공개 메시지입니다. 다른 형식·로그인 필요·접근 제한은 파일 또는 붙여넣기로 안내합니다. 페이지 스크립트·첨부 이미지·본문 속 링크는 실행하거나 조회하지 않습니다.</p>
      <label><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)} />이 공개 주소를 해당 서비스에 조회합니다. 서비스에는 접속 IP와 주소가 전달되며, 로그인 정보·프로젝트 코드·AI 분석 요청은 보내지 않습니다.</label>
      <button className="btn" disabled={!consent||!url.trim()} onClick={()=>void read()}>{busy?"공개 메시지 확인 중…":"공개 메시지 읽기 · AI 사용 없음"}</button>
    </fieldset>
    {error&&<p role="alert" className="ds-err">{error}</p>}
    {result&&<div className="knowledge-form">
      <p>텍스트 메시지 {result.messageCount}개 · {result.scope}</p>
      <p className="dim">출처: {result.url} · 조회만으로는 프로젝트에 자동 저장되지 않습니다.</p>
      <details><summary>추출된 원문 확인</summary><pre className="ds-result">{result.source.text}</pre></details>
      <button className="btn" disabled={disabled||busy} onClick={()=>onSource(result.source)}>이 내용으로 아래 가져오기 입력 채우기</button>
      <p className="dim">입력을 채운 뒤 기존 ‘원문·경고 미리보기’와 보존 동의를 진행하세요. 정본 반영·코딩 실행은 별도 승인입니다.</p>
    </div>}
  </details>;
}
