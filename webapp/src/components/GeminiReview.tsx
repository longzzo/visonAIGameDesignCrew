import {useState,useEffect,useRef} from "react";
import {createPortal} from "react-dom";

type Attachment={name:string;mime:string;data:string};
type Result={error?:string;saved?:boolean;cancelled?:boolean;models?:string[];more?:boolean;text?:string;
  version?:string;complete?:boolean;tokens?:number|null};
const api=()=> (window as Window & {veDesktop?:{geminiReview?:(body:object)=>Promise<Result>}}).veDesktop?.geminiReview;
const limit=10*1024*1024;

function GeminiForm({initial,close:unmount}:{initial:Attachment[];close:()=>void}){
  const modal=useRef<HTMLDialogElement>(null);
  function close(){modal.current?.close();unmount()}
  const key=useRef<HTMLInputElement>(null);
  const [files,setFiles]=useState(initial);
  const [prompt,setPrompt]=useState(initial.length?"첨부 1은 기준 시안, 첨부 2는 리터치입니다. 실제로 보이는 차이와 가독성 문제를 한국어로 설명해 주세요. 확인할 수 없는 점은 따로 적어 주세요.":"");
  const [saved,setSaved]=useState<boolean>();
  const operation=useRef(0);
  const [busy,setBusy]=useState(false);
  const [removing,setRemoving]=useState(false);
  const [models,setModels]=useState<string[]>([]);
  const [model,setModel]=useState("");
  const [result,setResult]=useState<Result>();
  const [message,setMessage]=useState("");
  async function run(action:string){
    const invoke=api();
    if(!invoke || (action!=="status" && saved===undefined))return;
    const token=++operation.current;
    setBusy(true);setMessage("처리 중…");
    try{
      const data=await invoke({action,...(action==="save"?{key:key.current?.value.trim()}:action==="review"?
        {prompt,model,consent:true,files:files.map(({mime,data})=>({mime,data}))}:{})});
      if(token!==operation.current)return;
      if(data.error)throw Error(data.error);
      if(["status","save","remove"].includes(action) && typeof data.saved!=="boolean")
        throw Error("Gemini 키 등록 상태를 확인할 수 없습니다.");
      if(data.saved!==undefined){setSaved(data.saved);setModels([]);setModel("");setRemoving(false)}
      if(data.models){setModels(data.models);setModel("")}
      if(data.text)setResult({...data,version:model+" · 실제 판본 "+data.version});
      setMessage(data.cancelled?"전송을 취소했습니다.":action==="save"?"이 PC에 저장했습니다. Google 응답은 아직 확인하지 않았습니다.":
        action==="remove"?"이 프로필에서 키를 삭제했습니다. Google에서 발급한 키는 별도로 폐기하세요.":
        data.models?"모델 "+data.models.length+"개 · 목록에 있어도 첨부 지원과 계정 한도는 다를 수 있습니다."+(data.more?" 첫 1,000개에서 검색했습니다.":""):"");
    }catch(e){
      if(token!==operation.current)return;
      if(["status","save","remove"].includes(action)){
        setSaved(undefined);setModels([]);setModel("");setRemoving(false);
      }
      setMessage(e instanceof Error?e.message:"처리 실패");
    }
    finally{if(token===operation.current){if(key.current)key.current.value="";setBusy(false)}}
  }
  useEffect(()=>{
    const d=modal.current!;d.showModal();void run("status");
    return ()=>{operation.current++;d.close()};
  },[]);
  const supported=files.every(f=>["image/png","image/jpeg","application/pdf"].includes(f.mime)) &&
    files.reduce((n,f)=>n+f.data.length*3/4-(f.data.match(/=+$/)?.[0].length||0),0)<=limit;
  async function select(list:File[]){
    setBusy(true);
    try{
      if(list.length>4||list.reduce((n,f)=>n+f.size,0)>limit)throw Error();
      const next=await Promise.all(list.map(file=>new Promise<Attachment>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve({name:file.name,mime:file.type,data:String(reader.result).split(",")[1]});
        reader.onerror=reject;reader.readAsDataURL(file);
      })));
      setFiles(next);setMessage("");setResult(undefined);
    }catch{setMessage("파일을 읽을 수 없습니다. 4개, 합계 10MiB까지 선택하세요. 기존 첨부는 유지됩니다.")}
    finally{setBusy(false)}
  }
  return <dialog ref={modal} className="dialog-input" aria-label="Gemini 검토"
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <div className="dialog-box">
      <strong className="dialog-title">Gemini · 이미지와 문서 검토</strong>
      <button type="button" className="btn small" disabled={busy} onClick={close}>닫기 · 결과는 자동 저장되지 않습니다</button>
      {!api()?<p>Windows 데스크톱 앱의 로컬 작업 화면에서 사용하세요.</p>:<>
        <span>선택형 Google API입니다. 구독 한도와 별개이며 자동 배정에 쓰지 않습니다. 무료 이용 시 자료가 제품 개선에 사용될 수 있습니다. 전송 전에 이용 조건을 확인하세요.</span><a className="btn" href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noreferrer">Google 요금·데이터 정책 열기 ↗</a>
        <span>{saved===undefined?(busy?"Gemini 키 확인 중":"Gemini 키 상태 미확인"):saved?"키 등록됨 · 이 Windows 계정의 앱 프로필에 암호화해 보관":"키 없음 · 다른 앱 기능은 그대로 사용할 수 있습니다."}</span>
        {saved===undefined&&!busy&&<button className="btn" onClick={()=>void run("status")}>Gemini 키 상태 다시 확인</button>}
        <input className="dialog-input" ref={key} disabled={busy||saved===undefined||removing} type="password" autoComplete="new-password" aria-label="Gemini API 키" placeholder="Google AI Studio에서 받은 키"/>
        <div><button className="btn" disabled={busy||saved===undefined||removing} onClick={()=>void run("save")}>{saved?"키 교체":"키 저장"}</button>{" "}
          {saved&&<button className="btn" disabled={busy} onClick={()=>removing?void run("remove"):setRemoving(true)}>{removing?"이 프로필의 키 삭제 확인":"키 삭제"}</button>}
          {removing&&<button className="btn" disabled={busy} onClick={()=>setRemoving(false)}>취소</button>}</div>
        <button className="btn" disabled={!saved||busy||removing} onClick={()=>void run("models")}>Google에서 모델 목록 조회</button>
        <select aria-label="Gemini 검토 모델" className="dialog-input" disabled={busy||!models.length} value={model} onChange={e=>setModel(e.target.value)}>
          <option value="">검토할 모델 선택</option>
          {models.map(id=><option key={id} value={id}>{id.slice(7)}</option>)}
        </select>
        <label htmlFor="gemini-request">검토 요청 · 프로젝트나 대화는 자동 첨부하지 않습니다</label>
        <textarea id="gemini-request" className="dialog-input" rows={4} maxLength={16000} value={prompt} disabled={busy} onChange={e=>setPrompt(e.target.value)}/>
        <label>첨부 선택·교체 · PNG, JPEG, PDF 최대 4개, 합계 10MiB
          <input type="file" multiple accept="image/png,image/jpeg,application/pdf" disabled={busy} onChange={e=>{
            const list=Array.from(e.target.files||[]);e.target.value="";if(list.length)void select(list);
          }}/></label>
        {files.map((file,i)=><span key={i}>{i+1}. {file.name}</span>)}
        {!!files.length&&<button className="btn small" disabled={busy} onClick={()=>setFiles([])}>첨부 비우기</button>}
        {!supported&&<span role="alert">지원 형식과 크기를 확인하세요.</span>}
        <button className="btn primary" disabled={busy||!saved||removing||!model||!prompt.trim()||!supported} onClick={()=>void run("review")}>Google 전송 전 확인</button>
        <span role="status">{message}</span>
        {result?.text&&<>
          <strong>마지막 응답 · {result.complete?"응답 종료":"미완료 · 일부 응답"}</strong>
          <span>{result.version} · Google 보고 토큰 {result.tokens??"미보고"}. 검토 의견이며 채택이나 권리 판정은 아닙니다.</span>
          <textarea aria-label="Gemini 검토 결과" className="dialog-input" rows={8} readOnly value={result.text}/>
          <button className="btn" onClick={()=>void navigator.clipboard.writeText(result.text!).then(()=>setMessage("복사했습니다."),()=>setMessage("결과를 직접 선택해 복사하세요."))}>검토 결과 복사</button>
        </>}
      </>}
    </div>
  </dialog>;
}

export function GeminiReview(){
  const [files,setFiles]=useState<Attachment[]|null>(null);
  useEffect(()=>{
    const open=(event:Event)=>setFiles((event as CustomEvent<Attachment[]>).detail||[]);
    window.addEventListener("ve:gemini",open);
    return ()=>window.removeEventListener("ve:gemini",open);
  },[]);
  return files&&createPortal(<GeminiForm initial={files} close={()=>setFiles(null)}/>,document.body);
}
