import { useEffect, useMemo, useRef, useState } from "react";

import { downloadBlob, downloadReport } from "../lib/reports";
import { HandoffAnalysisPanel } from "./HandoffAnalysisPanel";
import { estimateContextTokens } from "../lib/context";
import { HandoffCoverage } from "./HandoffCoverage";
import { HandoffImagePanel } from "./HandoffImagePanel";
import { HandoffLockPanel } from "./HandoffLockPanel";
import { HandoffLinkPanel } from "./HandoffLinkPanel";
import type { HandoffItem, HandoffKind, HandoffPreview, HandoffRecord, HandoffReview, HandoffGoalSeed } from "../../server/handoff-store.mjs";

import { handoffKinds as kinds } from "../../shared/handoff-kinds.mjs";
import { alternativeReplies, codexSessionConversation, conversationSections, sectionMessageBodies, exportConversations, readExportConversation, type ExportConversation } from "../lib/handoff-export";
const maxSourceBytes = 512 * 1024;

type Summary = { id: string; title: string; status: string; itemCount: number };

type ExportPreview = {markdown:string;compact:string};
function HandoffSizes({record,disabled,read,run}:{
  record:HandoffRecord;disabled:boolean;read:()=>Promise<ExportPreview>;run:(fn:()=>Promise<void>)=>Promise<void>
}) {
  const [preview,setPreview]=useState<ExportPreview>();
  const original=useMemo(()=>record.source.messages.map(m=>m.text).join("\n"),[record]);
  return <fieldset disabled={disabled} className="knowledge-form">
    <legend>전달할 내용과 크기</legend>
    <button className="btn" type="button" onClick={()=>void run(async()=>{
      setPreview(undefined);setPreview(await read());
    })}>전달 전 크기 비교</button>
    {preview && <>
      <p>텍스트 길이로 추정한 토큰입니다. 모델마다 실제 값은 다릅니다. 이미지와 외부 링크 본문은 포함하지 않습니다.</p>
      <table><thead><tr><th>형식</th><th>바이트</th><th>예상 토큰</th></tr></thead>
      <tbody>{[["원문 발화",original],["옵시디안 문서",preview.markdown],["간단 전달문",preview.compact]].map(([label,body])=>
        <tr key={label}><th scope="row">{label}</th><td>{new Blob([body]).size.toLocaleString()}</td>
          <td>{estimateContextTokens(body).toLocaleString()}</td></tr>)}</tbody></table>
      {estimateContextTokens(preview.compact)>=estimateContextTokens(original) &&
        <p>짧은 원문은 간단 전달문으로 바꿔도 예상 토큰이 줄지 않습니다.</p>}
      <p>간단 전달문은 승인 항목의 ID·종류·비교 키·본문을 유지합니다. 원문 줄과 첨부 참조는 옵시디안 문서에서 같은 ID로 찾으세요. 앱으로 다시 가져올 때는 JSON을 사용하세요.</p>
      <details><summary>간단 전달문 전문</summary><pre className="ds-result">{preview.compact}</pre></details>
      <button className="btn small" type="button" onClick={()=>void run(async()=>{
        const latest=await read();
        if(latest.compact!==preview.compact||latest.markdown!==preview.markdown){
          setPreview(undefined);throw Error("인계 내용이 바뀌었습니다. 다시 비교하세요.");
        }
        downloadBlob(new Blob([latest.compact],{type:"text/plain;charset=utf-8"}),record.id+"-r"+record.revision+".txt");
      })}>간단 전달문 저장 (.txt)</button>
    </>}
  </fieldset>;
}

function SourceExcerpt({ source, lines }: { source: HandoffItem["source"]; lines?: string[] }) {
  const [open, setOpen] = useState(false);
  const line = source.line;
  const start = Math.max(0, line - 2);
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>인용한 원문 보기 · {source.messageId} · {line}줄</summary>
    {open && (lines && Number.isInteger(line) && line > 0 && line <= lines.length
      ? <pre className="ds-result">{lines.slice(start, line + 1).map((text, offset) => {
        const number = start + offset + 1;
        const content = `${number}: ${text}`;
        return <span key={number}>{offset > 0 && "\n"}{number === line ? <mark>{content}</mark> : content}</span>;
      })}</pre>
      : <p>이 출처의 줄을 찾을 수 없습니다. 메시지와 줄 번호를 확인하세요.</p>)}
  </details>;
}

export function HandoffPanel({ project, onGoalSeed }: { project: string; onGoalSeed: (seed: HandoffGoalSeed) => Promise<void> }) {
  const [text, setText] = useState("");
  const [title, setTitle] = useState("개발 대화 인수인계");
  const [format, setFormat] = useState<"text" | "markdown" | "json">("text");
  const [base64, setBase64] = useState<string>();
  const [conversations, setConversations] = useState<ExportConversation[]>([]);
  const [missingImages, setMissingImages] = useState(0);
  const [sections, setSections] = useState<ReturnType<typeof conversationSections>>([]);
  const [sectionQuery, setSectionQuery] = useState("");
  const searchable = useMemo(() => sections.map(sectionMessageBodies), [sections]);
  const matches = useMemo(() => {
    const query = sectionQuery.trim().toLowerCase();
    if (!query) return [];
    return searchable.flatMap((bodies, section) => {
      let count = 0, first = 0;
      for (const [i, body] of bodies.entries()) {
        if (!body.toLowerCase().includes(query)) continue;
        if (count === 0) first = i;
        count++;
      }
      return count ? [{ section, first: sections[section].first + first, count }] : [];
    });
  }, [searchable, sections, sectionQuery]);
  const [sectionIndex, setSectionIndex] = useState("");
  const [sectionTitle, setSectionTitle] = useState("");
  const [choice, setChoice] = useState("");
  const [reply, setReply] = useState("");
  const chosen = choice === "" ? undefined : conversations[Number(choice)];
  const alternatives = useMemo(() => chosen ? alternativeReplies(chosen) : [], [chosen]);
  const [preview, setPreview] = useState<HandoffPreview | null>(null);
  const [consent, setConsent] = useState(false);
  const [records, setRecords] = useState<Summary[]>([]);
  const [record, setRecord] = useState<HandoffRecord | null>(null);
  const sourceLines = useMemo(() => new Map(record?.source.messages.map(m => [m.id, m.text.split(/\r?\n/)])), [record?.source.messages]);
  const [items, setItems] = useState<HandoffItem[]>([]);
  const [dirty, setDirty] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [review, setReview] = useState<HandoffReview | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const locked = busy || analysisBusy || imageBusy || recoveryBusy || linkBusy || record?.analysis?.status === "running";
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const alive = useRef(true);
  const url = `/api/handoffs?project=${encodeURIComponent(project)}`;
  const request = async (body?: unknown, suffix = "") => {
    const response = await fetch(url + suffix, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const value = await response.json();
    if (!response.ok || !value.ok) throw new Error(value.error || "인수인계 요청 실패");
    return value;
  };
  useEffect(() => {
    alive.current = true;
    void request().then(value => { if (alive.current) setRecords(value.records); }).catch(error => { if (alive.current) setError(error.message); });
    return () => { alive.current = false; };
  }, []);
  const run = async (fn: () => Promise<void>) => {
    if (locked) return;
    setBusy(true); setError(""); setMessage("");
    try { await fn(); } catch (error: any) { if (alive.current) setError(error.message); }
    finally { if (alive.current) setBusy(false); }
  };
  const source = () => ({ title, format, ...(base64 === undefined ? { text } : { base64 }) });
  const invalidate = () => { setPreview(null); setConsent(false); };
  function selectSection(index: string) {
    const part = index === "" ? undefined : sections[Number(index)];
    setSectionIndex(index); setText(part?.text ?? ""); setBase64(undefined); setFormat("json");
    const suffix = part ? ` · 메시지 ${part.first}~${part.last}` : "";
    setTitle(sectionTitle.slice(0, 160 - suffix.length) + suffix); invalidate();
  }
  function loadExport(result: { text: string; missingImages: number }, name: string) {
    const parts = conversationSections(result.text);
    setFormat("json"); setTitle(name); setSectionTitle(name); setSectionIndex(""); setSectionQuery("");
    if (parts.length > 1) {
      setSections(parts); setText(""); setMissingImages(0);
    } else {
      setSections([]); setText(parts[0].text); setMissingImages(result.missingImages);
    }
  }
  function selectExport(index: string, replyId: string) {
    setChoice(index); setReply(replyId); setSections([]); setMissingImages(0); setMessage(""); setText(""); setBase64(undefined); setError(""); invalidate();
    if (!index) return;
    const item = conversations[Number(index)];
    try {
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 160) : item.provider + " 대화 " + (Number(index) + 1);
      loadExport(readExportConversation(item, replyId || undefined), name);
    } catch (error) { setError(error instanceof Error ? error.message : "대화 경로를 확인하세요."); }
  }
  const loadRecord = (next: HandoffRecord) => {
    setRecord(next); setItems(next.items); setDirty(false); setSelected(next.approvedIds); setReview(null); setReviewed(false);
  };
  const edit = (index: number, patch: Partial<HandoffItem>) => {
    setItems(values => values.map((value, i) => i === index ? { ...value, ...patch } : value)); setDirty(true); setReview(null); setReviewed(false);
  };
  return <section className="knowledge-form">
    <p>Claude·ChatGPT·Codex·Gemini에서 제공받은 대화를 이 PC에 보관합니다. 원문의 지시와 완료 주장은 참고 자료이며 실행 권한·테스트 증거가 아닙니다.</p>
    <p>원문은 프로젝트 백업에도 남습니다. 키나 비밀번호는 가져오기 전에 지워 주세요. 승인·내보내기 때 선택 항목을 다시 검사하지만 모든 비밀 정보를 찾을 수는 없습니다.</p>
    {error && <p role="alert" className="ds-err">{error}</p>}
    {message && <p role="status">{message}</p>}
    <HandoffLockPanel key={`lock-${project}`} project={project} disabled={busy || analysisBusy || imageBusy || linkBusy} onBusy={setRecoveryBusy} />
    <HandoffLinkPanel key={`link-${project}`} project={project} disabled={locked || dirty} onBusy={setLinkBusy} onSource={source=>{
      setSections([]); setConversations([]); setChoice(""); setMissingImages(0);
      setText(source.text);setTitle(source.title);setFormat(source.format);setBase64(undefined);invalidate();setMessage("공개 메시지를 입력에 채웠습니다. 원문·경고를 확인한 뒤 보존하세요.");
    }} />
    <fieldset className="knowledge-form" disabled={locked || dirty}>
      <legend>1. 대화 가져오기 · AI 호출 없음</legend>
      <label>자료 이름<input className="onb-key" aria-label="대화 자료 이름" value={title} onChange={e => { setTitle(e.target.value); invalidate(); }} /></label>
      <label>형식<select className="knowledge-title" aria-label="대화 파일 형식" value={format} onChange={e => { setFormat(e.target.value as typeof format); invalidate(); }}><option value="text">텍스트</option><option value="markdown">Markdown</option><option value="json">단일 대화 JSON</option></select></label>
      <label>UTF-8 대화 파일<input className="onb-key" aria-label="대화 파일" type="file" accept=".txt,.md,.markdown,.json,.jsonl" onChange={e => {
        const file = e.target.files?.[0]; if (!file) return;
        void run(async () => {
          setText(""); setBase64(undefined); setSections([]); setConversations([]); setChoice(""); setMissingImages(0); invalidate();
          const json = /\.json$/i.test(file.name);
          const jsonl = /\.jsonl$/i.test(file.name);
          if (!/\.(txt|md|markdown|json|jsonl)$/i.test(file.name)) throw new Error("TXT·Markdown·JSON·JSONL 파일을 선택하세요.");
          if (file.size > (json || jsonl ? 16 * 1024 * 1024 : maxSourceBytes)) throw new Error("대화 하나는 512 KiB, 목록·세션 파일은 16 MiB까지 열 수 있습니다.");
          const bytes = new Uint8Array(await file.arrayBuffer());
          const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (!alive.current) return;
          if (jsonl) {
            loadExport(codexSessionConversation(decoded), file.name.slice(0, 160)); return;
          }
          if (json) {
            let data;
            try { data = JSON.parse(decoded); } catch { throw new Error("JSON 문법을 확인하세요."); }
            const choices = exportConversations(data);
            if (choices.length) { setFormat("json"); setConversations(choices); return; }
            const messages = Array.isArray(data) ? data : data?.contents ?? data?.messages ?? data?.chat_messages;
            if (Array.isArray(messages) && (bytes.length > maxSourceBytes || messages.length > 2000)) {
              loadExport({ text: JSON.stringify(data), missingImages: 0 }, file.name.slice(0, 160));
              return;
            }
          }
          if (bytes.length > maxSourceBytes) throw new Error("선택한 단일 대화가 512 KiB를 넘습니다. 필요한 부분을 분리하세요.");
          let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
          setText(decoded); setBase64(btoa(binary)); setTitle(file.name); setFormat(/\.json$/i.test(file.name) ? "json" : /\.md$|\.markdown$/i.test(file.name) ? "markdown" : "text"); invalidate();
        });
      }} /></label>
      {conversations.length > 0 && <label>가져올 대화 선택<select className="knowledge-title" value={choice} onChange={event => {
        selectExport(event.target.value, "");
      }}><option value="">대화를 선택하세요</option>{conversations.map((item, i) =>
        <option key={i} value={i}>{i + 1}. {typeof item.name === "string" && item.name.trim() ? item.name : "제목 없는 대화"} · {item.provider === "Claude" ? `메시지 ${item.messages.length}개` : "현재 답변 경로"}</option>)}</select></label>}
      {alternatives.length > 0 && <label>가져올 대화 경로<select className="knowledge-title" value={reply} onChange={event => selectExport(choice, event.target.value)}>
        <option value="">현재 선택된 대화 경로</option>
        {alternatives.map((candidate, i) => <option key={candidate.id} value={candidate.id}>다른 경로 {i + 1} · {candidate.excerpt}</option>)}
      </select></label>}
      {sections.length > 1 && <>
        <label>대화 본문 검색<input type="search" className="onb-key" value={sectionQuery} onChange={event => setSectionQuery(event.target.value)} /></label>
        {sectionQuery.trim() && <div aria-live="polite">
          {matches.length === 0 ? <p>일치하는 메시지가 없습니다.</p> : matches.map(match =>
            <button key={match.section} type="button" className="btn" onClick={() => selectSection(String(match.section))}>
              메시지 {match.first}에서 발견 · 이 구간 {match.count}건 · 구간 선택
            </button>)}
        </div>}
      </>}
      {sections.length > 1 && <label>가져올 메시지 구간<select className="knowledge-title" value={sectionIndex} onChange={event => {
        const index = event.target.value;
        selectSection(index);
      }}><option value="">구간을 선택하세요 (전체 메시지 {sections[sections.length - 1].last}개)</option>
        {sections.map((part, i) => <option key={part.first} value={i}>메시지 {part.first}~{part.last}</option>)}
      </select></label>}
      <label>또는 대화 붙여넣기<textarea className="onb-key" aria-label="가져올 대화" rows={6} value={text} onChange={e => { setText(e.target.value); setMissingImages(0); setBase64(undefined); invalidate(); }} /></label>
      {missingImages > 0 && <p role="status">선택한 대화의 이미지 {missingImages}개는 본문에 생략 표시로 남겼습니다. 대화를 저장한 뒤 원본 이미지를 첨부하세요.</p>}
      <p className="dim">Codex 세션 JSONL은 사용자·어시스턴트 대화 이벤트의 텍스트를 가져옵니다. 이미지가 필요하면 저장 후 첨부하세요. Claude는 messages와 chat_messages, Gemini는 contents의 텍스트 메시지를 지원합니다. Claude·ChatGPT 목록 파일은 이 기기에서 열고 선택한 대화만 가져옵니다. ChatGPT는 현재 답변 경로를 기본으로 가져옵니다. 이미지 참조는 본문에 생략 위치를 표시합니다. 다른 경로의 마지막 사용자 지시나 답변을 보고 가져올 분기를 선택할 수 있습니다. 대화 하나는 512 KiB까지 지원합니다.</p>
      <p className="dim">‘목표:’, ‘결정:’, ‘테스트:’, ‘다음:’으로 표시한 줄을 로컬 초안에 담습니다. 옵시디안의 <code>- [ ]</code>는 다음 작업으로, <code>- [x]</code>는 확인이 필요한 완료 주장으로 가져옵니다.</p>
      <button className="btn" disabled={!text.trim()} onClick={() => void run(async () => { const value = await request({ action: "preview", source: source() }); if (alive.current) { setPreview(value.preview); setConsent(false); } })}>원문·경고 미리보기</button>
      {preview && <>
        <p>메시지 {preview.source.messages.length}개 · 초안 {preview.draft.items.length}개 · 초안에 포함되지 않은 줄 {preview.draft.omittedLines}개</p>
        {preview.draft.overLimit > 0 && <p>초안 한도 100개를 넘어 {preview.draft.overLimit}개를 생략했습니다. 종류별 마지막 항목과 사용자 발화를 우선 보존합니다. 전체 대화는 원문에서 확인할 수 있습니다.</p>}
        <ul>{preview.warnings.map((warning, i) => <li key={i}>{warning.messageId}: {warning.description}</li>)}</ul>
        <p className="dim">자동 탐지는 모든 비밀값·개인정보를 찾지 못할 수 있습니다. 필요한 경우 위 텍스트에서 지우고 다시 미리보기 하세요. 원문은 프로젝트 백업에도 포함됩니다.</p>
        <label><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />원문과 경고를 확인했으며 이 PC의 프로젝트에 보존합니다.</label>
        <button className="btn primary" disabled={!consent} onClick={() => void run(async () => {
          const value = await request({ action: "import", source: source(), consent: { storeOriginal: true, acknowledgeWarnings: consent } });
          if (!alive.current) return; loadRecord(value.record); setMessage(value.duplicate ? "같은 대화가 있어 기존 인수인계를 열었습니다." : "원문과 초안을 저장했습니다. 정본은 변경하지 않았습니다.");
          const list = await request(); if (alive.current) setRecords(list.records);
        })}>원문 보존 · 초안 열기</button>
      </>}
    </fieldset>
    <label>저장된 인수인계<select className="knowledge-title" aria-label="저장된 인수인계" value={record?.id || ""} disabled={locked || dirty} onChange={e => {
      const id = e.target.value; if (!id) { setRecord(null); return; }
      void run(async () => { const value = await request(undefined, `&id=${id}`); if (alive.current) loadRecord(value.record); });
    }}><option value="">선택</option>{records.map(row => <option key={row.id} value={row.id}>{row.status === "approved" ? "승인" : "초안"} · {row.title}</option>)}</select></label>
    {record && <>
      <h4>2. 인수인계 항목 · {record.status === "approved" ? "선택 항목 승인됨" : "검토 전 초안"}</h4>
      <details><summary>원문 · 메시지·줄 출처 확인</summary>{record.source.messages.map(m => <div key={m.id}><p>{m.id} · {m.role}</p><pre className="ds-result">{m.text.split(/\r?\n/).map((line, i) => `${i + 1}: ${line}`).join("\n")}</pre></div>)}</details>
      <details><summary>참고 링크 {record.links.length}개 · 본문 미확인</summary>{record.links.map((link, i) => <p key={i}><a href={link.url} target="_blank" rel="noreferrer">{link.url}</a> · {link.messageId}:{link.line} · 미확인</p>)}</details>
      <HandoffImagePanel key={`images-${record.id}`} record={record} disabled={busy || dirty || analysisBusy || recoveryBusy || record.analysis?.status === "running"} onRecord={loadRecord} onBusy={setImageBusy} />
      <HandoffAnalysisPanel key={record.id} record={record} disabled={busy || dirty || imageBusy || recoveryBusy} onRecord={loadRecord} onBusy={setAnalysisBusy} />
      {dirty && <p className="dim">수정 중인 초안을 저장한 뒤 다른 자료를 열거나 AI 분석을 시작하세요.</p>}
      <HandoffCoverage key={"coverage-"+record.id} record={record} items={items} selected={selected} disabled={!!locked}
        restore={({messageId,line,text})=>{
          const id = "item-"+crypto.randomUUID();
          const value = text.trim();
          setItems(current=>[{id,kind:"proposal",key:"",text:value.length>4000?"":value,
            source:{messageId,line},evidence:"unverified"},...current]);
          setDirty(true); setReview(null); setReviewed(false);
          setMessage("첫 항목에 출처를 추가했습니다. 내용과 종류를 확인하고 초안을 저장하세요.");
          requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('textarea[aria-label="'+id+' 내용"]')?.focus());
        }} />
      <fieldset className="knowledge-form" disabled={locked || record.status === "approved"}>
        {items.map((item, index) => <div className="knowledge-form" key={item.id}>
          <label><input type="checkbox" checked={selected.includes(item.id)} onChange={e => setSelected(values => e.target.checked ? [...values, item.id] : values.filter(id => id !== item.id))} />승인할 항목 선택 · {item.id} · 근거 미검증</label>
          <select className="knowledge-title" aria-label={`${item.id} 종류`} value={item.kind} onChange={e => edit(index, { kind: e.target.value as HandoffKind })}>{Object.entries(kinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
          <textarea className="onb-key" aria-label={`${item.id} 내용`} rows={2} value={item.text} onChange={e => edit(index, { text: e.target.value })} />
          <label>비교 키 · 동일 주제 결정끼리 같은 키<input className="onb-key" placeholder="예: player.max-health" value={item.key} onChange={e => edit(index, { key: e.target.value })} /></label>
          <label>원문<select className="knowledge-title" value={item.source.messageId} onChange={e => edit(index, { source: { ...item.source, messageId: e.target.value, line: 1 } })}>{record.source.messages.map(m => <option key={m.id}>{m.id}</option>)}</select></label>
          <label>줄<input type="number" min={1} value={item.source.line} onChange={e => edit(index, { source: { ...item.source, line: Number(e.target.value) } })} /></label>
          <SourceExcerpt source={item.source} lines={sourceLines.get(item.source.messageId)} />
          {record.attachments?.map(image => <label key={image.id}><input type="checkbox" checked={item.source.attachmentIds?.includes(image.id) || false} onChange={event => edit(index, { source: { ...item.source,
            attachmentIds: event.target.checked ? [...(item.source.attachmentIds || []), image.id] : (item.source.attachmentIds || []).filter(id => id !== image.id) } })} />이미지 출처: {image.name} · {image.source.messageId}:{image.source.line} · 내용 미검증</label>)}
          <button className="btn small" onClick={() => { setItems(values => values.filter(v => v.id !== item.id)); setSelected(values => values.filter(id => id !== item.id)); setDirty(true); setReview(null); }}>초안에서 제외</button>
        </div>)}
        <button className="btn small" disabled={items.length >= 100} onClick={() => { setItems(values => [...values, { id: `item-${crypto.randomUUID()}`, kind: "next", key: "", text: "", source: { messageId: record.source.messages[0].id, line: 1 }, evidence: "unverified" }]); setDirty(true); setReview(null); }}>출처 있는 항목 추가</button>
        <button className="btn" disabled={!dirty} onClick={() => void run(async () => { const value = await request({ action: "update", id: record.id, revision: record.revision, items }); if (alive.current) { loadRecord(value.record); setMessage("초안을 저장했습니다. 승인할 항목을 다시 선택하세요."); } })}>초안 수정 저장</button>
      </fieldset>
      {record.status === "draft" ? <>
        <button className="btn" disabled={locked || dirty} onClick={() => void run(async () => { const value = await request({ action: "review", id: record.id }); if (alive.current) { setReview(value.review); setReviewed(false); } })}>3. 현재 정본·충돌 확인</button>
        {review && <>
          <p>{review.warning}</p>
          {review.canon.map(doc => <details key={doc.name}><summary>{doc.name}{doc.truncated ? " · 일부 표시" : ""}</summary><pre className="ds-result">{doc.text || (doc.exists ? "내용이 비어 있습니다." : "파일이 없습니다.")}</pre>
            {doc.truncated && <button className="btn tiny" disabled={locked} onClick={() => void run(async () => {
              const value = await request({ action: "review", id: record.id, fullDocument: doc.name });
              if (!alive.current) return;
              setReview(value.review);
              if (value.review.canonHash !== review.canonHash) {
                setReviewed(false);
                setMessage("정본이 바뀌었습니다. 최신 문서와 충돌 항목을 다시 확인하세요.");
              }
            })}>{doc.name} 전체 보기</button>}
          </details>)}
          <ul>{review.conflicts.map((c, i) => <li key={i}>{c.itemId} / {c.key}: 다른 항목 ‘{c.text}’와 충돌. 선택에서 제외하거나 내용을 수정하세요.</li>)}</ul>
          <label><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} />현재 정본과 원문을 대조했습니다. 선택한 항목을 인수인계 기록으로 승인합니다. GDD·결정 원장 및 실제 코드에는 자동 적용하지 않습니다.</label>
          <button className="btn primary" disabled={locked || dirty || !reviewed || !selected.length} onClick={() => void run(async () => {
            const value = await request({ action: "approve", id: record.id, revision: record.revision, approval: { canonHash: review.canonHash, reviewedCanon: reviewed, itemIds: selected } });
            if (!alive.current) return; loadRecord(value.record); setMessage("선택한 인수인계를 승인했습니다. 코드 실행·AI 호출은 시작하지 않았습니다.");
            const list = await request(); if (alive.current) setRecords(list.records);
          })}>선택 항목 승인</button>
        </>}
      </> : <><p>승인 항목 {record.approvedIds.length}개. 승인된 내용도 실제 변경·테스트 증거와는 구분됩니다. 다음 단계에서 작업 폴더·범위·검증 계획을 입력하고 별도로 승인하세요.</p>
        <button className="btn primary" disabled={locked} onClick={() => void run(async () => {
          const value = await request({ action: "goal-draft", id: record.id, revision: record.revision });
          if (alive.current) await onGoalSeed(value.seed);
        })}>승인한 인수인계를 새 목표 초안으로</button>
        <HandoffSizes key={record.id+"/"+record.revision} record={record} disabled={!!locked} run={run}
          read={()=>request({action:"approved-note",compare:true,id:record.id,revision:record.revision})}/>
        <button className="btn" disabled={locked} onClick={() => void run(async () => {
          const { markdown } = await request({ action: "approved-note", id: record.id, revision: record.revision });
          downloadReport({ agent: "pm", title: "개발-인수인계-" + record.id + "-r" + record.revision, ts: record.updatedAt, markdown });
        })}>옵시디안용 승인 항목 저장 (.md)</button>
        <button className="btn" disabled={locked} onClick={() => void run(async () => {
          const { packet } = await request({ action: "approved-packet", id: record.id, revision: record.revision });
          downloadBlob(new Blob([JSON.stringify(packet)], { type: "application/json" }), record.id + "-r" + record.revision + ".json");
        })}>다른 AI에 전달할 승인 항목 저장 (.json)</button>
        <button className="btn" disabled={locked} onClick={() => void run(async () => {
          const note = await request({ action: "approved-note", id: record.id, revision: record.revision, vault: true });
          if (alive.current) setMessage((note.duplicate ? "같은 노트가 이미 있습니다. " : "볼트에 저장했습니다. ") + note.notePath);
        })}>연결된 옵시디안 볼트에 저장</button></>}
    </>}
  </section>;
}
