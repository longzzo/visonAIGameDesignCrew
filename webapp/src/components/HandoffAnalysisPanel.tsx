import { useEffect, useRef, useState } from "react";
import type { HandoffRecord } from "../../server/handoff-store.mjs";

type Range = { messageId: string; startLine: number; endLine: number };
type Preview = { provider: string; model: string; estimatedTokens: number; budgetTokens: number; previewHash: string; notice: string;
  warnings: { messageId: string; description: string }[]; excerpts: (Range & { text: string })[] };
const statuses = { running: "분석 중", ready: "결과 검토 대기", applied: "초안에 반영됨", failed: "분석 실패", canceled: "중단됨", interrupted: "이전 실행 종료됨" };

export function HandoffAnalysisPanel({ record, disabled, onRecord, onBusy }: { record: HandoffRecord; disabled: boolean; onRecord: (record: HandoffRecord) => void; onBusy: (busy: boolean) => void }) {
  const first = record.source.messages[0];
  const [provider, setProvider] = useState("codex");
  const [range, setRange] = useState<Range>({ messageId: first.id, startLine: 1, endLine: first.text.split(/\r?\n/).length });
  const [ranges, setRanges] = useState<Range[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [consent, setConsent] = useState(false);
  const [replace, setReplace] = useState(false);
  const [rerun, setRerun] = useState(false);
  const [busy, setBusy] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const alive = useRef(true);
  const onRecordRef = useRef(onRecord); onRecordRef.current = onRecord;
  const revisionRef = useRef(record.revision); revisionRef.current = record.revision;
  const url = `/api/handoffs?project=${encodeURIComponent(record.project)}`;
  const pending = record.analysis?.status === "running";
  const invalidate = () => { setPreview(null); setConsent(false); };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { invalidate(); setReplace(false); }, [record.revision]);
  useEffect(() => {
    if (!busy && !pending) return;
    let loading = false;
    const timer = setInterval(async () => {
      if (loading) return; loading = true;
      try {
        const response = await fetch(`${url}&id=${record.id}`); const result = await response.json();
        if (alive.current && response.ok && result.ok && result.record.revision > revisionRef.current) onRecordRef.current(result.record);
      } catch { /* 분석 요청의 최종 결과 또는 사용자의 새로고침으로 재확인 */ }
      finally { loading = false; }
    }, 2000);
    return () => clearInterval(timer);
  }, [busy, pending, record.id, url]);
  const action = async (name: string) => {
    const control = ["cancel-analysis", "recover-analysis"].includes(name);
    if (busy && !control) return;
    if (!control) { setBusy(true); onBusy(true); }
    if (name === "analyze") setAnalyzing(true);
    setError(""); setMessage("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: name,
        id: record.id, revision: record.revision, provider, ranges: ranges.length ? ranges : [range], previewHash: preview?.previewHash,
        allowSubscription: consent, allowTransmission: consent, acknowledgeWarnings: consent, confirmed: name === "apply-analysis" ? replace : control,
        rerun, jobId: record.analysis?.jobId }) });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "분석 요청 실패");
      if (!alive.current) return;
      if (result.analysisPreview) { setPreview(result.analysisPreview); setConsent(false); }
      if (result.record && result.record.revision >= revisionRef.current) onRecordRef.current(result.record);
      if (result.message) setMessage(result.message);
    } catch (err) { if (alive.current) setError(err instanceof Error ? err.message : "분석 실패"); }
    finally { if (!control && alive.current) { setBusy(false); setAnalyzing(false); onBusy(false); } }
  };
  return <details><summary>구독 AI로 선택 원문 분석 · 선택 사항</summary>
    <p>원문 범위를 미리 보고 동의한 뒤 한 번 분석합니다. 결과는 검토 전 제안이며 초안·정본·코드를 자동으로 바꾸지 않습니다.</p>
    {error && <p role="alert" className="ds-err">{error}</p>}{message && <p role="status">{message}</p>}
    <fieldset className="knowledge-form" disabled={disabled || busy || pending || record.status !== "draft"}>
      <label>분석 구독<select className="knowledge-title" value={provider} onChange={event => { setProvider(event.target.value); invalidate(); }}><option value="codex">Codex</option><option value="claude">Claude</option></select></label>
      <label>분석할 메시지<select className="knowledge-title" value={range.messageId} onChange={event => {
        const selected = record.source.messages.find(item => item.id === event.target.value)!;
        setRange({ messageId: selected.id, startLine: 1, endLine: selected.text.split(/\r?\n/).length }); invalidate();
      }}>{record.source.messages.map(item => <option key={item.id}>{item.id}</option>)}</select></label>
      <label>시작 줄<input className="onb-key" type="number" min={1} value={range.startLine} onChange={event => { setRange({ ...range, startLine: Number(event.target.value) }); invalidate(); }} /></label>
      <label>끝 줄<input className="onb-key" type="number" min={1} value={range.endLine} onChange={event => { setRange({ ...range, endLine: Number(event.target.value) }); invalidate(); }} /></label>
      <button className="btn small" disabled={ranges.length >= 20} onClick={() => { setRanges(values => [...values, range]); invalidate(); }}>범위 목록에 추가 · 여러 메시지 선택 시</button>
      {ranges.map((item, index) => <p key={index}>{item.messageId} · {item.startLine}~{item.endLine}줄 <button className="btn small" onClick={() => { setRanges(values => values.filter((_, i) => i !== index)); invalidate(); }}>범위 제외</button></p>)}
      <button className="btn" onClick={() => void action("analysis-preview")}>분석 전송 범위 미리보기 · AI 사용 없음</button>
      {preview && <>
        <p>{preview.provider} · {preview.model || "CLI 기본 모델"} · 원문 약 {preview.estimatedTokens}/{preview.budgetTokens}토큰</p><p>{preview.notice}</p>
        {preview.warnings.map((warning, index) => <p key={index}>⚠ {warning.messageId}: {warning.description}</p>)}
        {preview.excerpts.map((excerpt, index) => <details key={index}><summary>보낼 원문 {excerpt.messageId}:{excerpt.startLine}~{excerpt.endLine}</summary><pre className="ds-result">{excerpt.text}</pre></details>)}
        <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />전송 내용·경고를 확인했으며 선택한 구독 사용과 원문 전송에 동의합니다.</label>
        {record.analysis && <label><input type="checkbox" checked={rerun} onChange={event => setRerun(event.target.checked)} />같은 요청도 새 구독 분석으로 다시 실행합니다. 이전 분석 결과가 교체됩니다.</label>}
        <button className="btn primary" disabled={!consent} onClick={() => void action("analyze")}>선택한 원문 구독 분석 시작</button>
      </>}
    </fieldset>
    {(analyzing || pending) && <p><button className="btn" onClick={() => void action("cancel-analysis")}>진행 중인 분석 중단 요청</button></p>}
    {pending && !busy && <button className="btn" onClick={() => void action("recover-analysis")}>이전 서버·CLI 종료 확인 후 복구</button>}
    {record.analysis && <>
      <p>분석 상태: {statuses[record.analysis.status]} · {record.analysis.provider} {record.analysis.error || ""}</p>
      {record.analysis.limitations && <p>분석 한계: {record.analysis.limitations}</p>}
      {record.analysis.items?.map(item => <details key={item.id}><summary>{item.text} · 미검증</summary><p>출처 {item.source.messageId}:{item.source.line}</p><blockquote>{item.quote}</blockquote></details>)}
      {record.analysis.status === "ready" && <>
        <label><input type="checkbox" checked={replace} onChange={event => setReplace(event.target.checked)} />분석 결과를 확인했으며 현재 초안 항목·이미지 출처 연결을 이 제안으로 교체합니다. 첨부 원본과 승인된 정본은 보존합니다.</label>
        <button className="btn" disabled={disabled || busy || !replace} onClick={() => void action("apply-analysis")}>검토한 분석 결과를 초안에 반영</button>
      </>}
    </>}
  </details>;
}
