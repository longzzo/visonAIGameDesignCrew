import { useState } from "react";
import type { AssetRecord, AssetImage } from "../../server/asset-store.mjs";
import { makeRequest, matchRequest, methods, readReply } from "../../shared/art-exchange";
import { licenseLabels } from "../../shared/asset-license";
import tool from "../artist.html?raw";

function download(name: string, text: string, type: string) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

export function ArtistExchange({ record, image, run, mutate, full }: {
  record: AssetRecord; image: AssetImage; full: boolean;
  run: (op: () => Promise<void>) => Promise<void>;
  mutate: (action: string, fields: object) => Promise<void>;
}) {
  const [brief, setBrief] = useState("");
  const [share, setShare] = useState(false);
  const [reply, setReply] = useState<Awaited<ReturnType<typeof readReply>>>();
  const [request, setRequest] = useState<{sha:string;brief:string}>();
  const [skip, setSkip] = useState(false);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);
  const [licenseStatus, setLicense] = useState("unknown");
  const [licenseNotes, setNotes] = useState("");
  async function load(file: File) {
    setRequest(undefined); setSkip(false); setReply(undefined); setError(""); setConsent(false); setLicense("unknown"); setNotes("");
    try {
      if (file.size > 6 * 1024 * 1024) throw Error("회신은 6 MiB 이하여야 합니다.");
      setReply(await readReply(await file.text(), record, image));
    } catch (e) { setError(e instanceof SyntaxError ? "JSON 형식 오류" : String(e)); }
  }
  return <details>
    <summary>다른 PC의 아티스트에게 요청 · 회신 가져오기</summary>
    <p>아티스트에게 요청 JSON과 팀에서 확인한 회신 도구 HTML을 전달하세요. 브라우저에서 도구를 열면 인터넷 없이 기준 이미지를 받고 회신을 만들 수 있습니다.</p>
    <button type="button" className="btn small" onClick={() => download("vision-artist.html", tool, "text/html")}>회신 도구 저장</button>
    <label>공유할 수정 요청 (한 줄에 한 항목)<textarea value={brief} maxLength={2000} onChange={event => { setBrief(event.target.value); setShare(false); }}/></label>
    <label><input type="checkbox" checked={share} onChange={event => setShare(event.target.checked)} />기준 이미지 원본, 에셋 제목, 프로젝트·대장·버전 정보와 요청을 공유할 권한이 있습니다.</label>
    <button className="btn small" type="button" disabled={!share} onClick={() =>
      download("request-" + image.raster.sha256.slice(0,12) + "-" + Date.now() + ".json", JSON.stringify(makeRequest(record,image,brief)), "application/json")}>기준 시안 포함 요청 저장</button>
    <p>같은 기준 시안을 선택하고 회신을 여세요. 파일 대조는 작성자 인증이나 사용권 확인을 대신하지 않습니다. 기준을 바꾸면 이 창의 입력은 초기화됩니다.</p>
    <label>아티스트 회신 JSON<input type="file" accept=".json" aria-label="아티스트 회신 JSON" onChange={event => {
      const file = event.target.files?.[0]; event.target.value = "";
      if (file) void run(() => load(file));
    }}/></label>
    {error && <p role="alert">{error}</p>}
    {reply && <fieldset className="knowledge-form">
      <legend>기준 시안과 회신 해시 일치</legend>
      {reply.revision !== record.revision && <p role="alert">요청 이후 대장이 변경됐습니다 · {reply.revision} → {record.revision}. 최신 의견과 승인 시안을 확인하세요.</p>}
      <p>{reply.artist} · {methods[reply.origin]} · {reply.name} · {reply.sha.slice(0,12)}</p>
      {reply.requestSha && <label>보낸 요청 JSON<input type="file" accept=".json" aria-label="보낸 요청 JSON" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = "";
        if (file) void run(async () => {
          setRequest(undefined); setSkip(false); setConsent(false); setError("");
          try {
            if (file.size > 6 * 1024 * 1024) throw Error("요청은 6 MiB 이하여야 합니다.");
            setRequest(await matchRequest(await file.arrayBuffer(),record,image,reply));
          } catch(e) { setError(String(e)); }
        });
      }}/></label>}
      {request ? <p className="whitespace-pre-wrap break-words">요청 원본 일치 · {request.brief || "요청문 없음"}</p>
        : <label><input type="checkbox" checked={skip} onChange={e => {setSkip(e.target.checked);setConsent(false);}}/>
            {reply.requestSha ? "보낸 파일을 대조하지 않고" : "이전 회신에 요청 해시가 없어"} 요청문 없이 등록합니다.</label>}
      <p className="whitespace-pre-wrap break-words">수정 내역 · {reply.notes}</p>
      <div className="grid grid-cols-2 gap-4">
        <img className="max-w-full" alt="회신 기준" src={"data:"+image.raster.mime+";base64,"+image.base64}/>
        <img className="max-w-full" alt="회신 수정본" src={"data:"+reply.mime+";base64,"+reply.base64}/>
      </div>
      <label>회신 사용권<select value={licenseStatus} onChange={event => { setLicense(event.target.value); setConsent(false); }}>
        {Object.entries(licenseLabels).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>사용권 근거<textarea maxLength={2000} value={licenseNotes} onChange={event => {setNotes(event.target.value); setConsent(false);}}/></label>
      <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />최신 대장과 회신 내용을 확인했고 이 프로젝트에 수정본을 보관합니다.</label>
      <button type="button" className="btn" disabled={!consent || full || (!request && !skip)} onClick={() => void run(async () => {
        const {artist,origin,notes,name,base64,revision} = reply;
        await mutate("add-retouch", {kind:"candidate",parentId:image.id,request,artist,origin,notes,name,base64,consent,
          provenance:{tool:"아티스트 오프라인 회신",source:"대장 개정 " + revision + " · " + name + (request ? "" : " · 요청문 미대조"),licenseStatus,licenseNotes}});
      })}>새 리터치로 등록 · 승인 별도</button>
    </fieldset>}
  </details>;
}
