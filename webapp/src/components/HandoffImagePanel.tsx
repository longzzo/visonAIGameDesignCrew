import { useEffect, useMemo, useRef, useState } from "react";
import type { HandoffImage, HandoffRecord } from "../../server/handoff-store.mjs";

export function HandoffImagePanel({ record, disabled, onRecord, onBusy }: { record: HandoffRecord; disabled: boolean; onRecord: (record: HandoffRecord) => void; onBusy: (busy: boolean) => void }) {
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [source, setSource] = useState({ messageId: record.source.messages[0].id, line: 1 });
  const omitted = useMemo(() => record.source.messages.flatMap(message =>
    message.text.split(/\r?\n/).flatMap((line, index) =>
      /^\[인계 시 이미지(?: \d+개)? 생략 · 원본 파일 별도 첨부 필요\]$/.test(line)
        ? [{ messageId: message.id, line: index + 1, label: line }] : [])), [record.source.messages]);
  const selectedMessage = record.source.messages.find(message => message.id === source.messageId);
  const lines = useMemo(() => selectedMessage?.text.split(/\r?\n/) ?? [], [selectedMessage]);
  const omittedIndex = omitted.findIndex(item => item.messageId === source.messageId && item.line === source.line);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<HandoffImage | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const alive = useRef(true);
  const fileInput = useRef<HTMLInputElement>(null);
  const invalidate = () => { setPreview(null); setConsent(false); };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { invalidate(); }, [record.revision]);
  const run = async (operation: () => Promise<void>) => {
    if (disabled || busy) return;
    setBusy(true); onBusy(true); setError(""); setMessage("");
    try { await operation(); } catch (error) { if (alive.current) setError(error instanceof Error ? error.message : "첨부 처리 실패"); }
    finally { if (alive.current) { setBusy(false); onBusy(false); } }
  };
  const request = async (action: string) => {
    const response = await fetch(`/api/handoffs?project=${encodeURIComponent(record.project)}`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, id: record.id, revision: record.revision, image: { ...file, source, note }, consent: { storeOriginal: consent, acknowledgePrivacy: consent } }) });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || "이미지 요청 실패");
    return result;
  };
  const showImage = (image: HandoffImage) => <>
    <p>{image.width} × {image.height} · {Math.ceil(image.bytes / 1024)} KiB · {image.source.messageId}:{image.source.line} · 내용 미검증</p>
    <img width="100%" src={`data:${image.mime};base64,${image.base64}`} alt={`${image.name} · 사용자가 제공한 참고 이미지`} />
    {image.note && <p>사용자 메모 · 미검증: {image.note}</p>}
    <p className="dim">원본 SHA-256: {image.sha256}</p>
  </>;
  return <details><summary>관련 이미지 · {record.attachments?.length || 0}/4개 · AI 전송 없음</summary>
    <p>PNG·JPEG 원본을 이 PC와 프로젝트 백업에 보관합니다. 이미지 속 비밀값·개인정보는 자동 탐지하지 않습니다. 이미지·메모는 구독 분석이나 목표 프롬프트에 자동 전송하지 않습니다.</p>
    {error && <p role="alert" className="ds-err">{error}</p>}{message && <p role="status">{message}</p>}
    {record.attachments?.map(image => <details key={image.id}><summary>{image.name} · {image.source.messageId}:{image.source.line} · 미검증</summary>{showImage(image)}</details>)}
    {record.status === "draft" && <fieldset className="knowledge-form" disabled={disabled || busy || (record.attachments?.length || 0) >= 4}>
      <label>관련 이미지 파일 · 정적 PNG/JPEG, 1 MiB 이하<input ref={fileInput} className="onb-key" type="file" accept=".png,.jpg,.jpeg" onChange={event => {
        const selected = event.target.files?.[0]; invalidate(); setFile(null); if (!selected) return;
        void run(async () => {
          if (selected.size > 1024 * 1024 || !/\.(png|jpe?g)$/i.test(selected.name)) throw new Error("1 MiB 이하 PNG·JPEG를 선택하세요.");
          const bytes = new Uint8Array(await selected.arrayBuffer());
          let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
          if (alive.current) setFile({ name: selected.name, base64: btoa(binary) });
        });
      }} /></label>
      {omitted.length > 0 && <label>생략된 이미지 위치로 이동<select className="knowledge-title" value={omittedIndex < 0 ? "" : omittedIndex}
        onChange={event => {
          const item = omitted[Number(event.target.value)];
          if (item) { setSource({ messageId: item.messageId, line: item.line }); invalidate(); }
        }}>
        <option value="" disabled>생략된 위치 선택</option>
        {omitted.map((item, index) => <option key={item.messageId + ":" + item.line} value={index}>{item.messageId} · {item.line}행 · {item.label}</option>)}
      </select></label>}
      <label>이미지 원문 메시지<select className="knowledge-title" value={source.messageId} onChange={event => { setSource({ messageId: event.target.value, line: 1 }); invalidate(); }}>
        {record.source.messages.map(item => <option key={item.id} value={item.id}>{item.id} · {item.text.split(/\r?\n/, 1)[0].slice(0, 48)}</option>)}
      </select></label>
      <label>이미지 원문 줄<input className="onb-key" type="number" min={1} max={lines.length} value={source.line} onChange={event => { setSource({ ...source, line: Number(event.target.value) }); invalidate(); }} /></label>
      <p className="dim">선택한 원문 · {lines[source.line - 1]?.slice(0, 220) || (source.line >= 1 && source.line <= lines.length ? "빈 줄" : "줄 번호를 확인하세요.")}</p>
      <label>이미지 메모 · 선택, 자동 검증 아님<textarea className="onb-key" rows={2} maxLength={2000} value={note} onChange={event => { setNote(event.target.value); invalidate(); }} /></label>
      <button className="btn" disabled={!file || !Number.isInteger(source.line) || source.line < 1 || source.line > lines.length} onClick={() => void run(async () => { const result = await request("image-preview"); if (alive.current) { setPreview(result.imagePreview); setConsent(false); } })}>이미지·규격 미리보기 · 저장·AI 호출 없음</button>
      {preview && <>
        {showImage(preview)}
        <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />이미지·메모의 비밀값·개인정보와 출처를 확인했고 원본의 로컬 보존·백업 포함에 동의합니다.</label>
        <button className="btn primary" disabled={!consent} onClick={() => void run(async () => {
          const result = await request("attach-image");
          if (!alive.current) return;
          onRecord(result.record); setFile(null); setNote(""); invalidate(); if (fileInput.current) fileInput.current.value = "";
          setMessage(result.duplicate ? "같은 이미지와 출처가 이미 보존되어 있습니다." : "참고 이미지를 보존했습니다. 필요한 내용을 초안에 적고 아래에서 이미지 출처를 연결하세요.");
        })}>확인한 이미지 원본 보존</button>
      </>}
    </fieldset>}
  </details>;
}
