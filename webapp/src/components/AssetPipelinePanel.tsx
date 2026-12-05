import { pendingRestoreEvent } from "../../shared/asset-restore-review";
import { assetLicense, licenseLabel } from "../../shared/asset-license";
import { approvalBlockReason, alphaLabels, alphaSummary } from "../lib/asset-review-report";
import { AssetBuildEvidencePanel } from "./AssetBuildEvidencePanel";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

// 미제출 파일은 현재 창의 메모리 안에서만 유지한다. 확인·동의는 복원하지 않는다.
const drafts = new Map<string, {
  file: { name: string; base64: string } | null;
  candidate: string; reviewNotes: Record<string, string>; decisionAuthor: string;
  kind: string; origin: AssetImage["origin"]; tool: string; model: string;
  settings: string; source: string; licenseStatus: string; licenseNotes: string;
}>();
const draftKey = (project: string, id: string) => JSON.stringify([project, id]);
import type { AssetImage, AssetRecord, AssetSpec } from "../../server/asset-store.mjs";
import type { ArtImage } from "../lib/art";
import { AssetPrefabPicker } from "./AssetPrefabPicker";
import { AssetUnityTransfer } from "./AssetUnityTransfer";
import { AssetRecordReports, AssetRetouchPanel } from "./AssetRetouchPanel";
import { AssetComfyPanel } from "./AssetComfyPanel";

const defaults = (): AssetSpec => ({ title: "", kind: "icon", purpose: "", brief: "", width: 128, height: 128, format: "png", alpha: "transparent", palette: [], commercial: false });
const labels = { draft: "명세 저장됨", review: "시안 검토", approved: "사용자 승인됨" };
export function AssetPipelinePanel({ project, gallery,initialId,commentVersion,meshVersion,imageVersion }: { project: string; gallery: ArtImage[];initialId?:string;commentVersion?:string;meshVersion?:string;imageVersion?:string }) {
  const [records, setRecords] = useState<{ id: string; title: string; status: AssetRecord["status"] }[]>([]);
  const [record, setRecord] = useState<AssetRecord | null>(null);
  const [spec, setSpec] = useState(defaults);
  const [palette, setPalette] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [fileInputKey, resetFileInput] = useState(0);
  const [kind, setKind] = useState("candidate");
  const [origin, setOrigin] = useState<AssetImage["origin"]>("unknown");
  const [tool, setTool] = useState("사용자 파일");
  const [model, setModel] = useState("");
  const [settings, setSettings] = useState("");
  const [source, setSource] = useState("");
  const [licenseStatus, setLicenseStatus] = useState("unknown");
  const [licenseNotes, setLicenseNotes] = useState("");
  const [consent, setConsent] = useState(false);
  const [galleryTs, setGalleryTs] = useState("");
  const [candidate, setCandidate] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const selectedCandidate = record?.candidates.find(image => image.id === candidate);
  const blockedReason = record && selectedCandidate ? approvalBlockReason(selectedCandidate, assetLicense(record, selectedCandidate).status) : "";
  const notes = reviewNotes[candidate] ?? "";
  const alive = useRef(true);
  const url = `/api/asset-pipeline?project=${encodeURIComponent(project)}`;
  const recordId = record?.id;
  const [decisionAuthor, setDecisionAuthor] = useState("");
  const hasDraft = !!file || Object.values(reviewNotes).some(note => !!note.trim());
  useLayoutEffect(() => {
    if (!recordId) return;
    const key = draftKey(project, recordId);
    if (!hasDraft) drafts.delete(key);
    else drafts.set(key, {file, candidate, reviewNotes, decisionAuthor, kind, origin, tool, model, settings, source, licenseStatus, licenseNotes});
  }, [project, recordId, hasDraft, file, candidate, reviewNotes, decisionAuthor, kind, origin, tool, model, settings, source, licenseStatus, licenseNotes]);
  const [observed, setObserved] = useState<{ id: string; revision: number | null } | null>(null);
  useEffect(() => {
    if (!recordId) return;
    const controller = new AbortController();
    let pending = false;
    const poll = async () => {
      if (document.hidden || pending) return;
      pending = true;
      let revision: number | null = null;
      try {
        const response = await fetch(url + "&view=revision&id=" + encodeURIComponent(recordId),
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
        if (response.ok) {
          const body = await response.json();
          if (Number.isSafeInteger(body.revision)) revision = body.revision;
        }
      } catch { /* 다음 조회까지 최신 개정을 확인할 수 없는 상태로 표시한다. */ }
      finally {
        if (!controller.signal.aborted) setObserved(previous =>
          previous?.id === recordId && previous.revision === revision ? previous : { id: recordId, revision });
        pending = false;
      }
    };
    void poll();
    const timer = window.setInterval(poll, 5000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      controller.abort(); window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll); window.removeEventListener("online", poll);
    };
  }, [url, recordId]);
  const request = async (body?: unknown, suffix = "") => {
    const response = await fetch(url + suffix, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const result = await response.json(); if (!response.ok || !result.ok) throw new Error(result.error || "에셋 요청 실패"); return result;
  };
  useEffect(() => {
    alive.current = true;let canceled=false;setBusy(true);
    void(async()=>{
      const result=await request();if(canceled)return;setRecords(result.records);
      if(initialId){const selected=await request(undefined,`&id=${encodeURIComponent(initialId)}`);if(!canceled)load(selected.record);}
    })().catch(error=>{if(!canceled)setError(error.message);}).finally(()=>{if(!canceled)setBusy(false);});
    return () => { canceled=true;alive.current = false; };
  }, []);
  const [followArchiveLink, setFollowArchiveLink] = useState(true);

  const [submittedRetouch, setSubmittedRetouch] = useState("");
  const waitingForLinkedAsset = !record && followArchiveLink && initialId;
  const linkedImage = followArchiveLink && record?.id === initialId ? imageVersion : undefined;
  const linkedImageRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    linkedImageRef.current?.scrollIntoView({ block: "center" });
  }, [linkedImage, record?.id]);
  const restoreEvent = pendingRestoreEvent(record);
  const load = (value: AssetRecord | null, imageSubmitted = false) => {
    if (value?.id !== record?.id) setSubmittedRetouch("");
    if (imageSubmitted || value?.id !== record?.id) {
      setDecisionAuthor("");
      setKind("candidate");
      setOrigin("unknown");
      setTool("사용자 파일");
      setModel("");
      setSettings("");
      setSource("");
      setLicenseStatus("unknown");
      setLicenseNotes("");
      setGalleryTs("");
    }
    setRecord(value);
    setCandidate(value?.approval?.candidateId || "");
    setReviewed(false);
    setReviewNotes({});
    setConsent(false);
    setFile(null);
    resetFileInput(key => key + 1);
    const draft = value && drafts.get(draftKey(project, value.id));
    if (value && draft) {
      setCandidate(value.candidates.some(item => item.id === draft.candidate && !item.retouch) ? draft.candidate : "");
      setReviewNotes(draft.reviewNotes);
      setDecisionAuthor(draft.decisionAuthor);
      if (!imageSubmitted) {
        setFile(draft.file); setKind(draft.kind); setOrigin(draft.origin);
        setTool(draft.tool); setModel(draft.model); setSettings(draft.settings);
        setSource(draft.source); setLicenseStatus(draft.licenseStatus); setLicenseNotes(draft.licenseNotes);
      }
    }
  };
  const saveChild = (value: AssetRecord) => { setRecord(value); setRecords(items => items.map(item => item.id === value.id ? { ...item, status: value.status } : item)); };
  function refreshRecord(latest: AssetRecord) {
    if (latest.id !== record?.id) {
      load(latest);
    } else {
      const originals = new Set(latest.candidates.filter(image => !image.retouch).map(image => image.id));
      setCandidate(current => originals.has(current) ? current : "");
      setReviewed(false);
      setConsent(false);
    }
    saveChild(latest);
  }
  const run = async (operation: () => Promise<void>) => {
    if (busy) return; setBusy(true); setError(""); setMessage("");
    try { await operation(); } catch (error) { if (alive.current) setError(error instanceof Error ? error.message : "에셋 처리 실패"); }
    finally { if (alive.current) setBusy(false); }
  };
  const [manualVersion, setManualVersion] = useState("");
  const mutate = async (action: string, fields: object, keepDraft = false) => {
    const result = await request({ action, id: record?.id, revision: record?.revision, ...fields });
    if (!alive.current) return;
    if (action === "add-retouch" && !result.duplicate) {
      setFollowArchiveLink(false);
      if (!keepDraft) setManualVersion(result.record.candidates.at(-1).id);
      setSubmittedRetouch(result.record.candidates.at(-1).id);
    }
    if (action === "add-image" || (action === "copy-gallery" && !file)) load(result.record, true);
    else {
      refreshRecord(result.record);
      if (action === "approve" && result.record.approval) {
        const id = result.record.approval.candidateId;
        setReviewNotes(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
      }
    }
    setMessage(action === "import-frame-reply" ? (result.duplicate ? "답장의 주석이 이미 저장되어 있습니다." : "답장의 주석을 저장했습니다.")
      : result.duplicate ? "동일한 원본이 이미 보존되어 있습니다." : "에셋 기록을 저장했습니다. Unity 프로젝트는 변경하지 않았습니다.");
    try {
      const list = await request(); if (alive.current) setRecords(list.records);
    } catch {
      if (!alive.current) return;
      const saved: AssetRecord = result.record;
      setRecords(items => [{ id: saved.id, title: saved.spec.title, status: saved.status }, ...items.filter(item => item.id !== saved.id)]);
      setMessage("에셋 기록을 저장했습니다. 다른 에셋의 최신 목록은 연결이 복구된 후 다시 열어 확인하세요.");
    }
  };
  const image = (value: AssetImage) => <details key={value.id} open={linkedImage === value.id || undefined} ref={linkedImage === value.id ? linkedImageRef : undefined}><summary>{value.name} · {value.inspection ? value.inspection.passed ? "규격 통과" : "규격 미통과" : "참고 이미지"}</summary>
    <img width={Math.min(value.raster.width, 600)} src={`data:${value.raster.mime};base64,${value.base64}`} alt={value.name} />
    <p>{value.raster.width}×{value.raster.height} · {alphaSummary(value.raster)} · 대표 색 {value.raster.sampledColors.join(" ")}</p>
    <p>출처: {value.provenance.tool} · 모델 {value.provenance.model || "미기록"} · {value.provenance.source || "미기록"}</p>
    <p>사용권 · {licenseLabel(value.provenance.licenseStatus)} · {value.provenance.licenseNotes || "근거 미입력"}</p>
    <pre className="ds-result">{value.provenance.settings || "제작 설정 미기록"}</pre>
    {value.inspection && <><p>{value.inspection.notice}</p>{value.inspection.errors.map(error => <p className="ds-err" key={error}>{error}</p>)}</>}
    <p className="dim">원본 SHA-256: {value.raster.sha256}</p>
  </details>;
  return <div className="doc-body"><section className="knowledge-form">
    <h3>에셋 제작 검토</h3><p>제작 요청 → 시안 보존 → 규격 검사 → 사용자 승인. 기존 갤러리와 로컬 파일을 사용할 수 있습니다. 이 화면은 AI 생성·설치를 자동 실행하지 않습니다.</p>
    {error && <p role="alert" className="ds-err">{error}</p>}{message && <p role="status">{message}</p>}
    {waitingForLinkedAsset && <div>
      <p role="status">{busy ? "선택한 에셋 기록을 읽고 있습니다…" : "연결된 에셋을 열지 못했습니다."} · {initialId}</p>
      {!busy && <button className="btn small" onClick={() => void run(async () => {
        const selected = await request(undefined, `&id=${encodeURIComponent(waitingForLinkedAsset)}`);
        const list = await request();
        if (alive.current) { setRecords(list.records); load(selected.record); }
      })}>연결된 에셋 다시 열기</button>}
    </div>}
    <label>저장된 에셋<select className="knowledge-title" value={waitingForLinkedAsset ? "linked" : record?.id || ""} disabled={busy} onChange={event => {
      const id = event.target.value;
      if (!id) { setFollowArchiveLink(false); setError(""); setMessage(""); load(null); return; }
      void run(async () => { const result = await request(undefined, `&id=${id}`); if (alive.current) load(result.record); });
    }}>{waitingForLinkedAsset && <option value="linked" disabled>연결된 에셋</option>}<option value="">새 제작 명세</option>{records.map(item => <option key={item.id} value={item.id}>{(item.id === recordId ? hasDraft : drafts.has(draftKey(project, item.id))) && "초안 · "}{labels[item.status]} · {item.title}</option>)}</select></label>
    {record && observed?.id === record.id && observed.revision === null &&
      <p role="status">최신 개정을 확인할 수 없습니다. 현재 표시된 기록은 v{record.revision}입니다. 자동으로 다시 확인합니다.</p>}
    {record && observed?.id === record.id && observed.revision !== null && observed.revision > record.revision &&
      <p role="status">새 에셋 기록 v{observed.revision}이 있습니다. 최신 에셋 기록을 불러와 변경 내용을 확인하세요.</p>}
    {record && <button className="btn tiny" disabled={busy} onClick={() => void run(async () => {
      const result = await request(undefined, `&id=${encodeURIComponent(record.id)}`);
      if (!alive.current) return;
      refreshRecord(result.record);
      setMessage(`최신 에셋 기록 v${result.record.revision}을 불러왔습니다.`);
    })}>최신 에셋 기록 불러오기</button>}
    {!record && !waitingForLinkedAsset ? <fieldset className="knowledge-form" disabled={busy}>
      <label>에셋 이름<input className="onb-key" value={spec.title} onChange={event => setSpec({ ...spec, title: event.target.value })} /></label>
      <label>용도<select className="knowledge-title" value={spec.kind} onChange={event => setSpec({ ...spec, kind: event.target.value as AssetSpec["kind"] })}><option value="icon">아이콘</option><option value="background">배경</option><option value="texture">텍스처</option><option value="ui">UI</option></select></label>
      <label>사용 위치<input className="onb-key" value={spec.purpose} onChange={event => setSpec({ ...spec, purpose: event.target.value })} /></label>
      <label>제작 요청<textarea className="onb-key" rows={3} value={spec.brief} onChange={event => setSpec({ ...spec, brief: event.target.value })} /></label>
      <label>가로 px<input className="onb-key" type="number" min={1} max={8192} value={spec.width} onChange={event => setSpec({ ...spec, width: Number(event.target.value) })} /></label>
      <label>세로 px<input className="onb-key" type="number" min={1} max={8192} value={spec.height} onChange={event => setSpec({ ...spec, height: Number(event.target.value) })} /></label>
      <label>파일 형식<select className="knowledge-title" value={spec.format} onChange={event => setSpec({ ...spec, format: event.target.value as AssetSpec["format"] })}><option value="png">PNG</option><option value="jpeg">JPEG</option></select></label>
      <label>투명도<select className="knowledge-title" value={spec.alpha} onChange={event => setSpec({ ...spec, alpha: event.target.value as AssetSpec["alpha"] })}>{Object.entries(alphaLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>팔레트 · 쉼표로 구분<input className="onb-key" placeholder="#6de0a5, #172235" value={palette} onChange={event => setPalette(event.target.value)} /></label>
      <label><input type="checkbox" checked={spec.commercial} onChange={event => setSpec({ ...spec, commercial: event.target.checked })} />상업적 사용 예정</label>
      <button className="btn primary" onClick={() => void run(() => mutate("create", { spec: { ...spec, palette: palette.split(",").map(text => text.trim()).filter(Boolean) } }))}>제작 명세 저장</button>
    </fieldset> : record && <>
      <p>{labels[record.status]} · {record.spec.title} · {record.spec.width}×{record.spec.height} · {record.spec.format.toUpperCase()} · {alphaLabels[record.spec.alpha]} · {record.spec.commercial ? "상업 사용 예정" : "상업 사용 미지정"}</p>
      <p>{record.spec.purpose} / {record.spec.brief}</p><p>팔레트: {record.spec.palette.join(" · ") || "미지정"}</p>
      {linkedImage && !record.candidates.some(image => image.id === linkedImage) && <p role="alert">연결된 이미지 버전을 현재 대장에서 찾을 수 없습니다.</p>}
      {record.references.map(image)}
      {record.references.length > 0 && record.candidates.length === 0 &&
        <AssetRecordReports key={"reports-" + record.id} project={project} record={record} busy={busy} run={run} />}
      {record.status !== "approved" && <AssetComfyPanel key={record.id} project={project} record={record} onSaved={saveChild} />}
      {hasDraft && <div>
        <p>미제출 메모와 파일은 이 앱 창에서 같은 에셋을 다시 열면 복원됩니다. 앱 종료·화면 새로고침 전에 보관하세요.</p>
        {Object.entries(reviewNotes).filter(([id,note]) => note.trim() && !record.candidates.some(item => item.id === id)).map(([id,note]) =>
          <label key={id}>원본이 없는 메모 · {id}<textarea readOnly value={note} onFocus={event => event.currentTarget.select()} /></label>)}
        <button className="btn tiny" disabled={busy} onClick={() => {
          if (!window.confirm("이 에셋의 미제출 원본 메모와 파일 선택을 지울까요? 승인본과 PC 원본은 유지됩니다.")) return;
          drafts.delete(draftKey(project, record.id));
          load(record, true);
        }}>미제출 초안 지우기</button>
      </div>}
      {record.status === "approved" && hasDraft &&
        <section className="knowledge-form" aria-label="승인 후 남은 초안">
          <strong role="status">에셋이 승인됐습니다. 아래 초안은 승인본에 반영되지 않았습니다.</strong>
          {record.candidates.filter(item => reviewNotes[item.id]?.trim()).map(item =>
            <label key={item.id}>{item.name} · 미제출 메모
              <textarea className="onb-key" readOnly value={reviewNotes[item.id]} onFocus={event => event.currentTarget.select()} />
            </label>)}
          {file && <a download={file.name} href={`data:application/octet-stream;base64,${file.base64}`}>미제출 파일 저장 · {file.name}</a>}
        </section>}
      <fieldset hidden={record.status === "approved"} className={record.status === "approved" ? undefined : "knowledge-form"} disabled={busy || record.status === "approved"}>
        <legend>시안·참고 보존 · 로컬 처리</legend>
        <label>제작 방식<select className="knowledge-title" value={origin} onChange={event => { setOrigin(event.target.value as AssetImage["origin"]); setConsent(false); }}>
          <option value="unknown">미확인</option><option value="ai_generated">AI 생성</option><option value="human_made">사람 직접 제작</option><option value="mixed">혼합 제작</option>
        </select></label>
        <label>제작 도구<input className="onb-key" value={tool} onChange={event => { setTool(event.target.value); setConsent(false); }} /></label>
        <label>모델 · 선택<input className="onb-key" value={model} onChange={event => { setModel(event.target.value); setConsent(false); }} /></label>
        <label>제작 설정 · 선택<textarea className="onb-key" value={settings} onChange={event => { setSettings(event.target.value); setConsent(false); }} /></label>
        <label>원본 출처 · 선택<input className="onb-key" value={source} onChange={event => { setSource(event.target.value); setConsent(false); }} /></label>
        <label>라이선스 상태<select className="knowledge-title" value={licenseStatus} onChange={event => { setLicenseStatus(event.target.value); setConsent(false); }}><option value="unknown">확인 필요</option><option value="user_confirmed">사용자가 확인함</option><option value="restricted">사용 제한 있음</option></select></label>
        <label>라이선스 근거·주의점<textarea className="onb-key" value={licenseNotes} onChange={event => { setLicenseNotes(event.target.value); setConsent(false); }} /></label>
        <label>파일 구분<select className="knowledge-title" value={kind} onChange={event => { setKind(event.target.value); setConsent(false); }}><option value="candidate">원본 시안 · 최대 4개, 각 4 MiB</option><option value="reference">참고 · 최대 3개, 각 1 MiB</option></select></label>
        {file && <p>보존할 파일 · {file.name}</p>}
        <label>PNG·JPEG 파일{file && " 교체"}<input className="onb-key" type="file" accept=".png,.jpg,.jpeg" key={`${record.id}-${fileInputKey}`} onChange={event => {
          const selected = event.target.files?.[0]; setFile(null); setConsent(false); if (!selected) return;
          void run(async () => { if (selected.size > 4 * 1024 * 1024) throw new Error("파일은 4 MiB 이하여야 합니다.");
            const bytes = new Uint8Array(await selected.arrayBuffer()); let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
            if (alive.current) setFile({ name: selected.name, base64: btoa(binary) }); });
        }} /></label>
        <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />이미지·출처·설정을 확인했으며 이 PC에 원본을 보존하고 프로젝트 백업에 포함합니다.</label>
        <button className="btn" disabled={!file || !consent} onClick={() => void run(() => mutate("add-image", { ...file, kind, origin, consent, provenance: { tool, model, settings, source, licenseStatus, licenseNotes } }))}>파일 보존·규격 검사</button>
        <label>기존 아트 갤러리<select className="knowledge-title" value={galleryTs} onChange={event => { setGalleryTs(event.target.value); setConsent(false); }}><option value="">선택</option>{gallery.map(item => <option key={item.ts} value={item.ts}>{item.request || item.prompt.slice(0, 80)}</option>)}</select></label>
        <button className="btn" disabled={!galleryTs || !consent} onClick={() => void run(() => mutate("copy-gallery", { ts: Number(galleryTs), consent, licenseStatus, licenseNotes }))}>갤러리 원본을 시안으로 복사·검사</button>
      </fieldset>
      {restoreEvent && <p>백업에서 복원한 시안입니다. 사용할 버전을 검토하고 다시 승인하세요.</p>}
      {record.candidates.map(value => <section className="knowledge-form" key={value.id}>{image(value)}
        {restoreEvent?.candidateId === value.id && <strong>복원 전 마지막 승인본 · 재검토 필요</strong>}
        {record.status !== "approved" && !value.retouch && <label><input type="radio" name={`candidate-${record.id}`} checked={candidate === value.id} onChange={() => { setCandidate(value.id); setDecisionAuthor(""); setReviewed(false); }} disabled={busy} />이 시안 검토</label>}
      </section>)}
      {record.status !== "approved" && record.candidates.some(image => !image.retouch) && <fieldset className="knowledge-form" disabled={busy}>
        <p>라이선스 ‘확인 필요’는 승인 후에도 그대로 표시됩니다. 사용 제한이 있거나 규격을 통과하지 않은 시안은 승인할 수 없습니다.</p>
        {blockedReason && <p>{blockedReason}</p>}
        <label>원본 시안 검토자 이름 (선택)<input value={decisionAuthor} maxLength={80} disabled={!candidate} onChange={event => { setDecisionAuthor(event.target.value); setReviewed(false); }} /></label>
        <label>검토 메모<textarea className="onb-key" value={notes} disabled={!candidate} onChange={event => { const note = event.target.value; setReviewNotes(previous => ({ ...previous, [candidate]: note })); setReviewed(false); }} /></label>
        <label><input type="checkbox" checked={reviewed} disabled={!candidate} onChange={event => setReviewed(event.target.checked)} />선택 시안의 화면·사용 위치·참고 스타일·팔레트·라이선스 상태를 확인했습니다.</label>
        <button className="btn primary" disabled={!selectedCandidate || !!blockedReason || !reviewed || !notes.trim()} onClick={() => void run(() => mutate("approve", { candidateId: candidate, notes, author: decisionAuthor.trim() || undefined, confirmed: reviewed, styleReviewed: reviewed, acknowledgeLicense: reviewed }))}>검토한 시안 승인</button>
      </fieldset>}
      {record.candidates.length > 0 && <AssetRetouchPanel submittedVersion={submittedRetouch} imageVersion={linkedImage} meshVersion={followArchiveLink && record.id===initialId?meshVersion:undefined} commentVersion={followArchiveLink && record.id===initialId?commentVersion:undefined} key={[record.id, manualVersion, imageVersion, meshVersion, commentVersion].join("/")} project={project} record={record} busy={busy} run={run} mutate={mutate} />}
      {record.candidates.some(candidate => candidate.retouch) && <AssetBuildEvidencePanel key={record.id + "/build-evidence/" + record.candidates.length} project={project} record={record} busy={busy} run={run} mutate={mutate} />}
      {record.prefabTarget && ["prepared", "applied"].includes(record.prefabTarget.stage ?? "") &&
        record.prefabTarget.candidateId !== record.approval?.candidateId &&
        <AssetPrefabPicker key={record.id + "/restore/" + record.revision} project={project} record={record}
          workdir={record.prefabTarget.workdir} onSaved={saveChild} restoreOnly />}
      {record.approval && <><p>승인 메모 · {record.approval.notes}</p>
        <p>승인 당시 사용권 · {licenseLabel(record.approval.licenseStatus)}</p>
        <AssetUnityTransfer key={record.id + "/" + record.approval.candidateId} project={project} record={record} onSaved={saveChild} />
      </>}
    </>}
  </section></div>;
}
