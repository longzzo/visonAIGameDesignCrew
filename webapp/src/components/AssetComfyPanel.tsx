import { useEffect, useRef, useState } from "react";
import type { AssetRecord } from "../../server/asset-store.mjs";
import type { ComfyCatalog, ComfyPreview } from "../../server/asset-comfy.mjs";

export function AssetComfyPanel({ project, record, onSaved }: { project: string; record: AssetRecord; onSaved: (record: AssetRecord) => void }) {
  const [input, setInput] = useState({ port: 8188, model: "", prompt: record.spec.brief, negative: "", seed: 1, steps: 20, cfg: 7, sampler: "euler", scheduler: "normal" });
  const [catalog, setCatalog] = useState<ComfyCatalog | null>(null);
  const [preview, setPreview] = useState<ComfyPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false), [externalStopped, setExternalStopped] = useState(false);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setPreview(null); setConfirmed(false); }, [record.revision]);
  const change = (patch: Partial<typeof input>) => { setInput(value => ({ ...value, ...patch })); setPreview(null); setConfirmed(false); if (patch.port !== undefined) setCatalog(null); };
  const run = async (action: string) => {
    if (busy) return; setBusy(true); setMessage("");
    try {
      const response = action === "status" ? await fetch(`/api/asset-pipeline?project=${encodeURIComponent(project)}&id=${encodeURIComponent(record.id)}`)
        : await fetch(`/api/asset-pipeline?project=${encodeURIComponent(project)}`, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, id: record.id, revision: record.revision, ...input, previewHash: preview?.previewHash, confirmed, externalStopped, newRequest: !!record.generation }) });
      const result = await response.json(); if (!response.ok || !result.ok) throw new Error(result.error || "ComfyUI 처리 실패");
      if (!alive.current) return;
      if (result.catalog) { setCatalog(result.catalog); change({ model: result.catalog.models[0] || "", sampler: result.catalog.samplers.includes("euler") ? "euler" : result.catalog.samplers[0], scheduler: result.catalog.schedulers.includes("normal") ? "normal" : result.catalog.schedulers[0] }); }
      if (result.preview) { setPreview(result.preview); setConfirmed(false); }
      if (result.record) { onSaved(result.record); setPreview(null); setConfirmed(false); setExternalStopped(false); }
      setMessage(result.notice || (action === "comfy-check" ? "로컬 노드·모델 목록을 확인했습니다. 아직 생성하지 않았습니다." : ""));
    } catch (error) { if (alive.current) { setMessage(error instanceof Error ? error.message : "ComfyUI 실패"); setPreview(null); setConfirmed(false); if (action === "comfy-check") setCatalog(null); } }
    finally { if (alive.current) setBusy(false); }
  };
  const job = record.generation;
  const states = { submitting: "제출 중 · 재시작 후에는 외부 큐 확인 필요", queued: "제출됨 · 결과 확인 대기", unknown: "제출 여부 불명 · 자동 재전송 안 함", collected: "시안 보존 완료 · 사용자 검수 필요", failed: "실행 실패", abandoned: "이전 작업 연결 해제" };
  const canStart = !job || ["collected", "failed", "abandoned"].includes(job.status);
  return <details><summary>ComfyUI로 시안 생성 · 선택 사항</summary><fieldset className="knowledge-form" disabled={busy}>
    <p>이미 설치·실행한 이 PC의 ComfyUI를 사용합니다. 기본 체크포인트 텍스트→이미지 경로이며 모델·확장 노드를 설치하지 않습니다.</p>
    <button className="btn" onClick={() => void run("status")}>저장된 생성 상태 다시 확인</button>
    {job && <><p>현재 작업: {states[job.status]} · {job.promptId || job.jobId}</p>{job.error && <p className="ds-err">{job.error}</p>}
      {job.status === "queued" && <button className="btn" onClick={() => void run("comfy-collect")}>기존 작업 결과 확인·시안 보존</button>}
      {["submitting", "unknown", "queued"].includes(job.status) && <><p>앱의 확인 중단·종료가 ComfyUI의 GPU 작업을 중단하지는 않습니다. ComfyUI에서 해당 작업을 확인하세요. 다른 작업 보호를 위해 전체 중단은 호출하지 않습니다.</p>
        <label><input type="checkbox" checked={externalStopped} onChange={event => setExternalStopped(event.target.checked)} />ComfyUI에서 이전 작업이 끝났거나 중단됐음을 직접 확인했습니다.</label>
        <button className="btn" disabled={!externalStopped} onClick={() => void run("comfy-abandon")}>이전 작업 연결 해제</button></>}
    </>}
    {canStart && <>
      <label>ComfyUI 로컬 포트<input className="onb-key" type="number" value={input.port} onChange={event => change({ port: Number(event.target.value) })} /></label>
      <button className="btn" onClick={() => void run("comfy-check")}>연결·설치된 모델 확인</button>
      {catalog && <><p>{catalog.notice}</p><label>설치된 체크포인트<select className="knowledge-title" value={input.model} onChange={event => change({ model: event.target.value })}>{catalog.models.map(name => <option key={name}>{name}</option>)}</select></label>
        <label>생성 프롬프트 · 1500자 이하<textarea className="onb-key" maxLength={1500} value={input.prompt} onChange={event => change({ prompt: event.target.value })} /></label>
        <label>제외 프롬프트<textarea className="onb-key" maxLength={500} value={input.negative} onChange={event => change({ negative: event.target.value })} /></label>
        <label>시드<input className="onb-key" type="number" min={0} max={4294967295} value={input.seed} onChange={event => change({ seed: Number(event.target.value) })} /></label>
        <label>생성 단계<input className="onb-key" type="number" min={1} max={50} value={input.steps} onChange={event => change({ steps: Number(event.target.value) })} /></label>
        <label>CFG<input className="onb-key" type="number" min={1} max={20} step={0.5} value={input.cfg} onChange={event => change({ cfg: Number(event.target.value) })} /></label>
        <label>샘플러<select className="knowledge-title" value={input.sampler} onChange={event => change({ sampler: event.target.value })}>{catalog.samplers.map(name => <option key={name}>{name}</option>)}</select></label>
        <label>스케줄러<select className="knowledge-title" value={input.scheduler} onChange={event => change({ scheduler: event.target.value })}>{catalog.schedulers.map(name => <option key={name}>{name}</option>)}</select></label>
        <button className="btn" onClick={() => void run("comfy-preview")}>생성 전송 내용 미리보기</button></>}
      {preview && <><p>{preview.endpoint} · {preview.width}×{preview.height} · PNG 1개</p><pre className="ds-result">{preview.positive}</pre><p>제외 조건: {preview.negative || "없음"}</p><p>{preview.notice}</p>
        <details><summary>기본 생성 워크플로 확인</summary><pre className="ds-result">{JSON.stringify(preview.workflow, null, 2)}</pre></details>
        <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />로컬 GPU 사용·입력 전송·ComfyUI와 프로젝트의 원본 보존에 동의합니다.{job ? " 새 생성 요청을 한 번 더 보냅니다." : ""}</label>
        <button className="btn primary" disabled={!confirmed} onClick={() => void run("comfy-start")}>확인한 조건으로 시안 1개 생성 요청</button></>}
    </>}
    {message && <p role="status">{message}</p>}
  </fieldset></details>;
}
