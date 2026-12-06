import { useEffect, useRef, useState } from "react";
import { getBraveKeyStatus, setBraveKey } from "../lib/gdd";
import { getModelsInfo, registerModelKey, type ModelsInfo } from "../lib/models";

type CloudProvider = "github" | "nvidia" | "brave";

const PROVIDERS: Array<{
  id: CloudProvider;
  icon: string;
  name: string;
  badge: string;
  description: string;
  placeholder: string;
}> = [
  {
    id: "github",
    icon: "◉",
    name: "GitHub Models",
    badge: "선택 · 클라우드 AI",
    description: "GPT 계열 모델을 에이전트에 배정할 때 사용합니다. Fine-grained PAT의 Models 읽기 권한이 필요합니다.",
    placeholder: "github_pat_…",
  },
  {
    id: "nvidia",
    icon: "◆",
    name: "NVIDIA NIM",
    badge: "선택 · AI·이미지",
    description: "클라우드 추론과 지원되는 이미지 생성에 사용합니다. build.nvidia.com에서 발급받을 수 있습니다.",
    placeholder: "nvapi-…",
  },
  {
    id: "brave",
    icon: "⌕",
    name: "Brave Search",
    badge: "선택 · 웹 리서치",
    description: "에이전트가 최신 자료를 웹에서 검색할 때 사용합니다. 키가 없어도 직접 연 페이지 조회는 가능합니다.",
    placeholder: "BSA…",
  },
];

type ManageKey=(input:{action:string;key?:string})=>Promise<{saved?:boolean;error?:string}>;
const personalKey=(globalThis as {veDesktop?:{nvidiaKey?:ManageKey}}).veDesktop?.nvidiaKey;
function PersonalNim({refresh}:{refresh:()=>Promise<void>}){
  const [saved,setSaved]=useState<boolean>();
  const [key,setKey]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [remove,setRemove]=useState(false);
  const request=useRef(0);
  async function manage(action:string){
    if(action!=="status"&&saved===undefined)return;
    const token=++request.current;
    setBusy(true);setError("");
    try{
      const r=await personalKey!({action,...(action==="save"?{key:key.trim()}:{})});
      if(token!==request.current)return;
      if(r.error || typeof r.saved!=="boolean")throw Error(r.error || "개인 NVIDIA 키 상태를 확인할 수 없습니다.");
      setSaved(r.saved);
      if(action!=="status")await refresh();
    }catch(e){
      if(token!==request.current)return;
      setSaved(undefined);setError(e instanceof Error?e.message:"Windows 개인 저장소를 확인하세요.");
    }finally{
      if(token===request.current){setKey("");setRemove(false);setBusy(false)}
    }
  }
  useEffect(()=>{void manage("status");return ()=>{request.current++}},[]);
  return <section className="onb-ready min-w-0" aria-label="개인 NVIDIA 키">
    <b>개인 NVIDIA · {saved===undefined?(busy?"확인 중":"상태 미확인"):saved?"저장됨 · 응답 미확인":"미등록"}</b>
    <p className="onb-p dim">build.nvidia.com에서 키와 평가 조건을 확인하세요. 이 Windows 계정에 암호화해 보관합니다. 팀의 OpenClaw 키와 이미지 생성 설정은 바뀌지 않습니다.</p>
    <input type="password" aria-label="개인 NVIDIA 키 입력" autoComplete="off" className="onb-key w-full min-w-0" placeholder="이 프로필에서 사용할 NVIDIA 키" value={key} disabled={busy||remove||saved===undefined} maxLength={512} onChange={e=>setKey(e.target.value)}/>
    <div className="flex flex-wrap gap-2">
      <button className="btn small" type="button" disabled={busy||remove||saved===undefined||!key.trim()} onClick={()=>manage("save")}>{saved?"개인 키 교체":"개인 키 저장"}</button>
      {saved===undefined&&!busy&&<button className="btn small" type="button" onClick={()=>manage("status")}>개인 NVIDIA 키 상태 다시 확인</button>}
      {saved&&<button className="btn small" type="button" disabled={busy} onClick={()=>remove?manage("remove"):setRemove(true)}>{remove?"이 PC에서 삭제 확인":"개인 키 삭제"}</button>}
      {remove&&<button type="button" disabled={busy} onClick={()=>setRemove(false)}>취소</button>}
    </div>
    <p className="onb-p dim">역할별 자동 배정의 API 목록에서 ‘개인 NVIDIA’를 선택해 허용하세요. 공개 자료 평가에 동의한 간단한 요청만 전송합니다. 키가 열리지 않으면 같은 Windows 계정에서 다시 등록하세요. 삭제해도 이미 보낸 요청은 취소되지 않습니다.</p>
    {error&&<p role="alert">{error}</p>}
  </section>
}

export function UserKeyCenter({ onNotice }: { onNotice?: (message: string) => void }) {
  const [models, setModels] = useState<ModelsInfo | null>(null);
  const [brave, setBrave] = useState<boolean>();
  const request = useRef(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<CloudProvider | null>(null);
  const [values, setValues] = useState<Record<CloudProvider, string>>({ github: "", nvidia: "", brave: "" });
  const [notes, setNotes] = useState<Partial<Record<CloudProvider, string>>>({});

  const refresh = async () => {
    const current = ++request.current;
    setLoading(true);
    const [modelInfo, braveStatus] = await Promise.allSettled([getModelsInfo(), getBraveKeyStatus()]);
    if (current !== request.current) return;
    setModels(modelInfo.status === "fulfilled" ? modelInfo.value : null);
    setBrave(braveStatus.status === "fulfilled" ? braveStatus.value : undefined);
    setLoading(false);
  };

  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, []);

  const configured = (provider: CloudProvider) =>
    provider === "brave" ? brave : models?.providers?.[provider];

  const save = async (provider: CloudProvider) => {
    const key = values[provider].trim();
    if (key.length < 10 || saving || loading || configured(provider) === undefined) return;
    setSaving(provider);
    setNotes((current) => ({ ...current, [provider]: "보호 저장소에 등록하는 중…" }));
    try {
      if (provider === "brave") await setBraveKey(key);
      else await registerModelKey(provider, key);
      setValues((current) => ({ ...current, [provider]: "" }));
      setNotes((current) => ({
        ...current,
        [provider]: "✅ 등록 완료 · 입력값은 화면에서 지웠습니다.",
      }));
      onNotice?.("🔐 사용자 키를 보호 저장소에 등록했습니다. 값은 앱 화면이나 프로젝트 파일에 표시되지 않습니다.");
      await refresh();
    } catch (error: any) {
      setValues((current) => ({ ...current, [provider]: "" }));
      setNotes((current) => ({
        ...current,
        [provider]: `⚠️ ${String(error?.message || error).slice(0, 120)} · 안전을 위해 입력값을 지웠습니다.`,
      }));
    } finally {
      setSaving(null);
    }
  };

  const localReady = models?.subscription?.localReady;
  return (
    <>
      <div className="onb-q">
        내 AI·검색 키 <span className="dim">키는 사용자가 직접 입력하며, 등록된 원문은 다시 보여주지 않습니다.</span>
      </div>
      <div className="onb-ready-grid">
        <div className={`onb-ready ${localReady ? "ok" : ""}`}>
          <b>🖥️ 로컬 Ollama · {loading ? "확인 중" : localReady === undefined ? "상태 미확인" : localReady ? "모델 준비됨" : "모델 준비 필요"}</b>
          <p className="onb-p dim">구독만 사용하면 설치를 건너뛸 수 있습니다. 로컬 처리를 원하면 시스템 상태센터에서 Ollama와 모델 준비 상태를 확인하세요.</p>
          <span className="onb-tag">키 불필요 · 선택</span>
        </div>
        {PROVIDERS.map((provider) => {
          if(provider.id==="nvidia"&&personalKey)return <PersonalNim key="personal" refresh={refresh}/>;
          const ready = configured(provider.id);
          const value = values[provider.id];
          return (
            <div className={`onb-ready ${ready ? "ok" : "warn"}`} key={provider.id}>
              <b>{provider.icon} {provider.name} · {loading ? "확인 중" : ready === undefined ? "상태 미확인" : ready ? "등록됨" : "미등록"}</b>
              <p className="onb-p dim">{provider.description}</p>
              <span className={`onb-tag ${ready ? "ok" : ""}`}>{provider.badge}</span>
              <input
                className="onb-key"
                type="password"
                value={value}
                onChange={(event) => setValues((current) => ({ ...current, [provider.id]: event.target.value }))}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) void save(provider.id);
                }}
                placeholder={ready ? "새 키를 입력하면 기존 키를 교체합니다" : provider.placeholder}
                aria-label={`${provider.name} API 키`}
                autoComplete="new-password"
                spellCheck={false}
              />
              <div className="onb-ready-actions">
                <button
                  className="btn tiny primary"
                  onClick={() => void save(provider.id)}
                  disabled={loading || ready === undefined || saving !== null || value.trim().length < 10}
                >
                  {saving === provider.id ? "보호 저장 중…" : ready ? "키 교체" : "키 등록"}
                </button>
                {!loading && ready === undefined && <button type="button" className="btn tiny" onClick={() => void refresh()}>{provider.name} 상태 다시 확인</button>}
                <span>{ready === undefined ? "연결 상태를 확인하면 키를 등록하거나 교체할 수 있습니다." : ready ? "등록 상태 확인됨 · 보호 여부는 시스템 보안 카드에서 확인하세요." : "기능을 쓸 때만 등록해도 됩니다."}</span>
              </div>
              {notes[provider.id] && <p className="onb-p dim">{notes[provider.id]}</p>}
            </div>
          );
        })}
      </div>
    </>
  );
}
