import { providerNames } from "../lib/allocation";
import { classifySimpleRequest } from "../../shared/simple-routing.mjs";
import { ReportLink } from "./ReportLink";
import { useEffect, useMemo, useRef, useState } from "react";
import { messageChatFiles, chatInputExcerpt, messageDocumentBudget, CHAT_FILE_ACCEPT, CHAT_FILE_BYTES, CHAT_FILE_COUNT, CHAT_IMAGE_BYTES, chatFileEndpoint, type ChatFile } from "../../shared/chat-files";
import { AGENT_MAP, DEFAULT_REPORT_TOPIC } from "../lib/agents";
import { uiConfirm, uiPrompt } from "../lib/dialog";
import { useVE } from "../store";
import { Markdown } from "./Markdown";
import { SubscriptionAllocation } from "./SubscriptionAllocation";
import { measurePixelChanges } from "../lib/pixel-changes";
import { PixelChangeBounds } from "./PixelChangeBounds";
import { downloadBlob } from "../lib/reports";

const isPicture = (file: File) => /\.(png|jpe?g)$/i.test(file.name);
const defaultFileRequest = "첨부된 자료를 요약해 줘";
const simpleLabels = { summarize: "요약", tag: "분류", format: "서식 정리", extract: "항목 추출" };

function ChatFileLibrary({ project, agent, attachmentMessages, disabled, onAttach }: {
  project: string; agent: string; attachmentMessages: number; disabled: boolean; onAttach: (file: ChatFile) => void;
}) {
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<ChatFile[]>([]);
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setFiles([]);
    setStatus("첨부 목록을 불러오는 중…");
    async function load() {
      const response = await fetch(chatFileEndpoint(project, agent, { list: "1" }), { signal: controller.signal });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data.files)) throw new Error();
      if (controller.signal.aborted) return;
      setFiles(data.files);
      setStatus(data.incomplete ? "일부 첨부 기록을 읽을 수 없습니다." : data.files.length ? "" : "저장된 첨부가 없습니다.");
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setStatus("첨부 목록을 열 수 없습니다. 접었다가 다시 열어 주세요.");
    });
    return () => controller.abort();
  }, [open, project, agent, attachmentMessages]);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>이 담당자에게 올린 첨부 파일</summary>
    {status && <p role="status">{status}</p>}
    <ul className="max-h-48 overflow-y-auto">
      {files.map(file => <li key={file.id}><a download={file.name} href={chatFileEndpoint(project, agent, { id: file.id })}>
        {file.name} · {file.bytes.toLocaleString("ko-KR")}바이트
      </a>{" "}<button type="button" className="btn tiny" disabled={disabled}
        aria-label={file.name + " 다시 첨부"} onClick={() => onAttach(file)}>다시 첨부</button></li>)}
    </ul>
  </details>;
}

function JsonReplyDownload({ text, source, ts }: { text: string; source?: string; ts: number }) {
  const json = useMemo(() => {
    const trimmed = text.trim();
    const fenced = /^```json[^\S\r\n]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
    if (!fenced && !trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    const content = fenced ? fenced[1] : trimmed;
    try { JSON.parse(content); return content; } catch { return null; }
  }, [text]);
  if (json === null) return null;
  const base = source?.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_").slice(0, 90);
  const name = base ? `변환-${base}.json` : `채팅-응답-${ts}.json`;
  return <button className="btn tiny" title={name} onClick={() => downloadBlob(
    new Blob([json], { type: "application/json;charset=utf-8" }), name)}>JSON 파일 저장</button>;
}

function DraftPixelComparison({ before, after }: { before: File; after: File }) {
  const [result, setResult] = useState<{ before: File; after: File; text: string; diff?: ReturnType<typeof measurePixelChanges> }>();
  const afterUrl = useFileUrl(after);
  async function compare() {
    const urls = [before, after].map(file => URL.createObjectURL(file));
    try {
      const images = await Promise.all(urls.map(async url => {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
      }));
      const diff = measurePixelChanges(images[0], images[1]);
      const bounds = diff.count ? ` · 변경 영역 왼쪽 위 (${diff.left}, ${diff.top}), ${diff.width}×${diff.height}px` : "";
      setResult({ before, after, diff, text: `변경 픽셀 ${diff.count.toLocaleString("ko-KR")}개${bounds}` });
    } catch {
      setResult({ before, after, text: "두 이미지를 읽을 수 있고 픽셀 크기가 같아야 비교할 수 있습니다." });
    } finally {
      urls.forEach(url => URL.revokeObjectURL(url));
    }
  }
  return <div><button type="button" className="btn small" onClick={() => void compare()}>첨부 이미지 픽셀 비교</button>
    {result?.before === before && result.after === after && <>
      <p role="status">{result.text}</p>
      {afterUrl && !!result.diff?.count && <figure>
        <figcaption>수정본 · {after.name}</figcaption>
        <PixelChangeBounds src={afterUrl} width={result.diff.imageWidth} height={result.diff.imageHeight} changes={result.diff} />
      </figure>}
    </>}
  </div>;
}

function useFileUrl(file: File) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url;
}

function DraftThumbnail({ file }: { file: File }) {
  const url = useFileUrl(file);
  return url ? <img src={url} alt="" width={64} /> : null;
}

function DocumentExcerpt({ url, budget }: { url: string; budget?: number }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setText(null); setError("");
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const excerpt = await response.json();
        if (!controller.signal.aborted) setText(budget === undefined ? excerpt.text : chatInputExcerpt(excerpt.text, budget));
      } catch {
        if (!controller.signal.aborted) setError("본문을 열 수 없습니다. 원본 다운로드를 확인하세요.");
      }
    })();
    return () => controller.abort();
  }, [open, url, budget]);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{budget === undefined ? "첨부 문서 추출 본문 확인" : "이 메시지의 모델 입력용 발췌 확인"}</summary>
    {open && (error ? <p role="alert">{error}</p> : text !== null ? <>
      {budget === undefined && <p>이전 메시지에 문서별 입력 분량이 없어 저장된 추출 본문을 표시합니다.</p>}
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap">{text}</pre>
    </> : <p>본문을 불러오는 중…</p>)}
  </details>;
}

export function ChatPanel() {
  const {
    activeAgent,
    activeProject,
    chatEpoch,
    chats,
    chatBusy,
    sendChat,
    newChatSession,
    reflectToGdd,
    pendingVerify,
    requestPmVerify,
    approveVerify,
    rejectVerify,
    generateReport,
    reportBusy,
    feed,
    openProfile,
  } = useVE();
  const agent = AGENT_MAP[activeAgent];
  const msgs = chats[activeAgent] ?? [];
  const busy = chatBusy[activeAgent] ?? false;
  const rBusy = reportBusy[activeAgent] ?? false;
  const pv = pendingVerify[activeAgent];
  const [input, setInput] = useState("");
  const [multiline, setMultiline] = useState(() => {
    try { return localStorage.getItem("ve-chat-multiline") === "1"; }
    catch { return false; }
  });
  const shortcut = multiline ? "Ctrl+Enter 전송, Enter 줄바꿈" : "Enter 전송, Shift+Enter 줄바꿈";
  const [files, setFiles] = useState<File[]>([]);
  const storedFiles = useRef(new WeakMap<File, ChatFile>());
  const pictures = files.filter(isPicture);
  const previewKind = classifySimpleRequest(input.trim() || (files.length ? defaultFileRequest : ""), pictures.length > 0);
  const [localAttachments, setLocalAttachments] = useState(false);
  const [fileError, setFileError] = useState("");
  const [allocationAgent, setAllocationAgent] = useState("");
  const allocationTrigger = useRef<HTMLButtonElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const epoch = chatEpoch[activeAgent] ?? 1;
  /** "chat" = 오너와의 1:1 대화, "work" = 이 에이전트가 팀 안에서 한 일(피드 필터) */
  const [tab, setTab] = useState<"chat" | "work">("chat");
  const bottomRef = useRef<HTMLDivElement>(null);

  const WORK_LABEL: Record<string, string> = {
    draft: "초안",
    review: "동료 검토",
    revision: "수정본",
    summary: "통합/결론",
    talk: "협업 발언",
    instruction: "지시",
  };
  const workLog = feed.filter(
    (m) => m.from === activeAgent && ["draft", "review", "revision", "summary", "talk"].includes(m.kind)
  );

  const hasConclusion = msgs.some((m) => m.role === "assistant" && !m.error && m.text.trim());

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs.length, msgs[msgs.length - 1]?.text?.length, pv?.status]);

  useEffect(() => {
    setFiles([]);
    setLocalAttachments(false);
    setFileError("");
    setUploading(false);
    return () => {
      upload.current?.abort();
      upload.current = null;
    };
  }, [activeProject, activeAgent, epoch]);

  const addFiles = (picked: File[]) => {
    if (!activeProject || uploading || busy || !picked.length) return;
    const next = [...files, ...picked];
    const allowed = CHAT_FILE_ACCEPT.split(",");
    if (next.length > CHAT_FILE_COUNT) return setFileError("한 메시지에 최대 4개를 첨부할 수 있습니다.");
    if (picked.some(file => !allowed.some(ext => file.name.toLowerCase().endsWith(ext))))
      return setFileError("PNG, JPEG, PDF, TXT, Markdown, CSV, JSON, LOG를 첨부할 수 있습니다.");
    if (picked.some(file => !file.size || file.size > CHAT_FILE_BYTES))
      return setFileError("파일은 1개당 최대 4 MiB입니다.");
    if (next.filter(isPicture).reduce((size, file) => size + file.size, 0) > CHAT_IMAGE_BYTES)
      return setFileError("이미지는 한 메시지에 합계 6 MiB까지 첨부할 수 있습니다.");
    setFileError("");
    setFiles(next);
  };

  async function attachStored(record: ChatFile) {
    if (!activeProject || busy || upload.current) return;
    if (files.some(file => storedFiles.current.get(file)?.id === record.id)) {
      setFileError("이미 이 메시지에 첨부한 파일입니다.");
      return;
    }
    const controller = new AbortController();
    upload.current = controller;
    setUploading(true);
    try {
      const response = await fetch(chatFileEndpoint(activeProject, activeAgent, { id: record.id }), { signal: controller.signal });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const file = new File([blob], record.name, { type: record.mime });
      storedFiles.current.set(file, record);
      addFiles([file]);
    } catch {
      if (!controller.signal.aborted) setFileError("보관한 첨부 원본을 읽을 수 없습니다.");
    } finally {
      if (upload.current === controller) {
        upload.current = null;
        setUploading(false);
      }
    }
  }

  function moveFile(index: number, direction: -1 | 1) {
    setFiles(current => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const ordered = [...current];
      [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
      return ordered;
    });
  }

  const submit = async () => {
    const t = input.trim();
    if ((!t && !files.length) || busy || upload.current) return;
    if (!files.length) {
      setInput("");
      void sendChat(t);
      return;
    }
    if (!activeProject) return;
    const controller = new AbortController();
    upload.current = controller;
    setUploading(true);
    setFileError("");
    try {
      const saved: ChatFile[] = [];
      for (const file of files) {
        const stored = storedFiles.current.get(file);
        if (stored) {
          if (!saved.some(item => item.id === stored.id)) saved.push(stored);
          continue;
        }
        const response = await fetch(chatFileEndpoint(activeProject, activeAgent, { name: file.name }), {
          method: "POST", body: file, signal: controller.signal,
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result?.file) throw new Error(result?.error || `'${file.name}' 파일을 저장할 수 없습니다.`);
        storedFiles.current.set(file, result.file);
        if (!saved.some(item => item.id === result.file.id)) saved.push(result.file);
      }
      const current = useVE.getState();
      if (controller.signal.aborted || current.activeProject !== activeProject || current.activeAgent !== activeAgent
        || (current.chatEpoch[activeAgent] ?? 1) !== epoch || current.chatBusy[activeAgent]) return;
      setFiles([]);
      setLocalAttachments(false);
      setInput("");
      void sendChat(t || defaultFileRequest, messageChatFiles(saved), false, localAttachments);
    } catch (error) {
      if (!controller.signal.aborted) {
        const count = files.filter(file => storedFiles.current.has(file)).length;
        const message = error instanceof Error ? error.message : "첨부 파일을 저장할 수 없습니다.";
        setFileError(count ? `${message} 첨부 ${files.length}개 중 ${count}개 저장됨. 다시 전송하면 남은 파일부터 저장합니다.` : message);
      }
    } finally {
      if (upload.current === controller) {
        upload.current = null;
        setUploading(false);
      }
    }
  };

  return (
    <section className="chat-panel">
      <div className="panel-head">
        <button
          className="agent-emoji big as-btn"
          style={{ background: agent.color + "22", borderColor: agent.color + "55" }}
          onClick={() => openProfile(activeAgent)}
          title="프로필 열기 — 이 에이전트의 모델/API를 여기서 바꿉니다"
        >
          {agent.emoji}
        </button>
        <div className="head-meta">
          <div className="head-name">{agent.name}</div>
          <div className="head-role">{agent.role}</div>
        </div>
        <div className="chat-tabs">
          <button className={`doc-tab ${tab === "chat" ? "on" : ""}`} onClick={() => setTab("chat")} title="오너와의 1:1 대화">
            💬 대화
          </button>
          <button
            className={`doc-tab ${tab === "work" ? "on" : ""}`}
            onClick={() => setTab("work")}
            title="이 에이전트가 회의·협업에서 한 일만 모아 봅니다"
          >
            📜 작업 기록{workLog.length > 0 ? ` ${workLog.length}` : ""}
          </button>
        </div>
        {activeAgent !== "pm" && (
          <button
            className="btn small"
            disabled={busy || !hasConclusion || pv?.status === "running"}
            onClick={() => void requestPmVerify(activeAgent)}
            title="이 대화의 결론을 PM이 기존 기획과 대조해 검증합니다. 승인하셔야만 GDD에 반영되며, 반영 직전 버전은 자동 백업됩니다."
          >
            🧾 PM 검증 → GDD 반영
          </button>
        )}
        <button
          className="btn small"
          disabled={busy || rBusy}
          onClick={() => {
            void uiPrompt(`${agent.name}에게 요청할 보고서 주제`, {
              message: "현재 GDD 전체를 근거로 정식 명세서 수준의 문서를 작성해 보고서함에 저장합니다.",
              defaultValue: DEFAULT_REPORT_TOPIC[activeAgent] ?? `${agent.sectionTitle} 명세서`,
              confirmLabel: "📋 작성 요청",
            }).then((topic) => {
              if (topic?.trim()) void generateReport(activeAgent, topic.trim());
            });
          }}
          title="현재 GDD를 근거로 정식 보고서(명세서)를 작성해 프로젝트 보고서함에 저장합니다. 아트 명세서, 개발 명세서, 일정표 등."
        >
          {rBusy ? (
            <>
              <span className="spinner" /> 작성 중…
            </>
          ) : (
            "📋 보고서"
          )}
        </button>
        <button className="btn small" disabled={busy || uploading} onClick={() => newChatSession(activeAgent)} title="새 컨텍스트로 대화 시작">
          🧹 새 대화
        </button>
      </div>

      {tab === "work" ? (
        <div className="chat-scroll">
          {workLog.length === 0 && (
            <div className="empty-hint">
              아직 작업 기록이 없습니다.
              <br />
              <span className="dim">오케스트레이션·협업 세션에서 {agent.name}가 한 발언과 산출물이 여기에 모입니다.</span>
            </div>
          )}
          {workLog.map((m) => (
            <div key={m.id} className="work-entry">
              <div className="work-head">
                <span className={`feed-kind k-${m.kind}`}>{WORK_LABEL[m.kind] ?? m.kind}</span>
                {m.to && AGENT_MAP[m.to] && (
                  <span className="dim">→ {AGENT_MAP[m.to].emoji} {AGENT_MAP[m.to].name}</span>
                )}
                <span className="feed-time">
                  {new Date(m.ts).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}
                </span>
              </div>
              <Markdown text={m.text} />
            </div>
          ))}
        </div>
      ) : (
        <>
      {activeProject && <ChatFileLibrary key={JSON.stringify([activeProject, activeAgent])} project={activeProject}
        agent={activeAgent} attachmentMessages={msgs.filter(m => m.files?.length).length}
        disabled={uploading || busy} onAttach={record => void attachStored(record)} />}
      <div className="chat-scroll">
        {msgs.length === 0 && (
          <div className="empty-hint">
            {agent.emoji} {agent.name}에게 기획 질문을 보내보세요.
            <br />
            <span className="dim">
              논의가 끝나면 <b>🧾 PM 검증</b>을 눌러 결론을 검증받고, 승인하면 GDD에 반영됩니다.
            </span>
          </div>
        )}
        {msgs.map((m, index) => (
          <div key={m.id} className={`bubble ${m.role} ${m.error ? "error" : ""}`}>
            {m.role === "assistant" ? <Markdown text={m.text || "…"} /> : <div className="user-text">{m.text}</div>}
            {m.role === "assistant" && m.error && /\[AI_PAUSED\] (간단한 작업을 실행할 허용 경로가 없습니다|첨부 이미지의 로컬 검토를 실행할 수 없습니다|로컬 첨부 검토를 위해)/.test(m.text) && (
              <div><p>로컬 모델을 사용하려면 연결 설정에서 ‘간단한 작업은 로컬로 먼저 처리’를 켜고 저장한 뒤 같은 요청을 다시 보내세요.</p>
              <button className="btn small" onClick={event => window.dispatchEvent(new CustomEvent("ve:open-fallback-settings", { detail: event.currentTarget }))}>로컬·NVIDIA 연결 설정 열기</button>
              <button className="btn small" onClick={event => {
                allocationTrigger.current = event.currentTarget;
                setAllocationAgent(activeAgent);
              }}>{agent.name}의 간단한 작업 모델 설정</button>
              {index === msgs.length - 1 && msgs[index - 1]?.role === "user" && <button className="btn small" disabled={busy || uploading} onClick={() => {
                const request = msgs[index - 1];
                void sendChat(request.text, request.files, false, request.localAttachments);
              }}>같은 요청 다시 보내기</button>}
              {index === msgs.length - 1 && msgs[index - 1]?.role === "user" && !msgs[index - 1].files?.length &&
                m.text.includes("공개·비기밀 내부 평가 자료인지") && <button className="btn small" disabled={busy || uploading} onClick={async () => {
                  const source = msgs[index - 1].text;
                  if (!await uiConfirm("이 메시지를 NVIDIA 평가 경로로 재시도할까요?", {
                    message: "아래 메시지가 공개 가능한 비기밀 자료이고 계정의 평가 이용 조건을 확인한 경우에만 허용하세요.\n\n" + source,
                    confirmLabel: "이 메시지에만 허용",
                  })) return;
                  const current = useVE.getState();
                  if (current.activeProject === activeProject && current.activeAgent === activeAgent &&
                    current.chats[activeAgent]?.at(-1)?.id === m.id && !current.chatBusy[activeAgent]) void sendChat(source, [], true);
                }}>NVIDIA 평가로 재시도</button>}</div>
            )}
            {activeProject && m.role === "assistant" && /^rp-\d{1,15}$/.test(m.id) &&
              <ReportLink key={activeProject + m.id} timestamp={Number(m.id.slice(3))} />}
            {activeProject && m.files?.length ? <div className="section-chips" aria-label="메시지 첨부">
              {m.localAttachments && <small>로컬 전용으로 요청</small>}
              {m.files.map(file => {
                const original = chatFileEndpoint(activeProject, activeAgent, { id: file.id });
                return <div key={file.id}>
                  {file.kind === "image" && <a href={original} aria-label={`${file.name} 원본 다운로드`}>
                    <img src={chatFileEndpoint(activeProject, activeAgent, { id: file.id, preview: "1" })} alt={file.name} width={144} loading="lazy" />
                  </a>}
                  {file.kind === "document" && <DocumentExcerpt url={chatFileEndpoint(activeProject, activeAgent, { id: file.id, excerpt: "1" })} budget={messageDocumentBudget(m.files!, file.id)} />}
                  <div><a className="btn tiny" href={original} download={file.name}>{file.name} ↓</a>{file.truncated && <small> · AI 입력용 발췌</small>}</div>
                </div>;
              })}
            </div> : null}
            {m.role === "assistant" && !m.streaming && !m.error && m.text && (
              <div className="bubble-actions">
                {(m.responseProvider || m.responseModel) && <small className="dim">
                  {m.responseProvider && "응답 경로 · " + (Object.prototype.hasOwnProperty.call(providerNames, m.responseProvider) ? providerNames[m.responseProvider] : m.responseProvider)}
                  {m.responseProvider && " / "}
                  {m.responseModel ? "응답 모델 · " + m.responseModel : "세부 모델 미보고"}
                  {m.requestCounts && ` / 이 요청의 모델 호출 ${m.requestCounts.calls}회 중 구독 ${m.requestCounts.subscriptionCalls}회`}
                  {!!m.requestCounts?.failedCalls && ` (실패한 시도 ${m.requestCounts.failedCalls}회 포함)`}
                </small>}
                <JsonReplyDownload text={m.text} ts={m.ts} source={msgs[index - 1]?.files?.length === 1 ? msgs[index - 1].files?.[0].name : undefined} />
                <button
                  className="btn tiny"
                  title={`검증 없이 바로 GDD "${agent.sectionTitle}" 섹션에 반영 (직전 버전 자동 백업)`}
                  onClick={() => void reflectToGdd(activeAgent, m.text)}
                >
                  📌 바로 반영
                </button>
                <span
                  className="drag-hint"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData("application/x-ve-agent", activeAgent);
                    e.dataTransfer.setData("text/plain", m.text);
                  }}
                  title="오른쪽 GDD 패널로 드래그해서 반영"
                >
                  ⠿ 드래그
                </span>
              </div>
            )}
            {m.streaming && <span className="cursor">▍</span>}
          </div>
        ))}
        {busy && msgs[msgs.length - 1]?.role === "user" && (
          <div className="bubble assistant pending">
            <span className="spinner" /> {agent.name}가 작성 중… <span className="dim">(로컬 모델은 수십 초 걸릴 수 있음)</span>
          </div>
        )}

        {/* PM 검증 → 오너 승인 카드 */}
        {pv?.status === "running" && (
          <div className="bubble assistant pending">
            <span className="spinner" /> 🎯 PM이 결론을 기존 기획과 대조 검증 중…
          </div>
        )}
        {pv?.status === "error" && (
          <div className="bubble assistant error">
            ⚠️ PM 검증 실패: {pv.error}{" "}
            <button className="btn tiny" onClick={() => void requestPmVerify(activeAgent)}>
              재시도
            </button>
          </div>
        )}
        {pv?.status === "ready" && (
          <div className="verify-card">
            <div className="verify-head">🎯 PM 검증 의견</div>
            <Markdown text={pv.verdict || "(의견 없음)"} />
            <details className="verify-preview">
              <summary>📄 반영안 미리보기 ("{agent.sectionTitle}" 섹션 갱신본)</summary>
              <Markdown text={pv.finalText || ""} />
            </details>
            <div className="verify-actions">
              <button className="btn primary" onClick={() => void approveVerify(activeAgent)}>
                ✅ 승인 — GDD 반영 (직전 버전 자동 백업)
              </button>
              <button className="btn" onClick={() => rejectVerify(activeAgent)}>
                ❌ 반영 안 함
              </button>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {files.length > 0 && <>
        <div className="section-chips" aria-label="전송할 첨부">
          {files.map((file, index) => (
            <div key={`${file.name}-${index}`}>
              {isPicture(file) && <DraftThumbnail file={file} />}
              <div>
                <span>{files.length > 1 && `${index + 1}. `}{file.name}</span>{" "}
                {files.length > 1 && <>
                  <button type="button" className="btn tiny" disabled={uploading || index === 0}
                    aria-label={`${file.name} 앞 순서로`} onClick={() => moveFile(index, -1)}>앞으로</button>{" "}
                  <button type="button" className="btn tiny" disabled={uploading || index === files.length - 1}
                    aria-label={`${file.name} 뒤 순서로`} onClick={() => moveFile(index, 1)}>뒤로</button>{" "}
                </>}
                <button type="button" className="btn tiny" disabled={uploading}
                  aria-label={`${file.name} 첨부 제거`}
                  onClick={() => { setFiles(files.filter((_, i) => i !== index)); if (files.length === 1) setLocalAttachments(false); setFileError(""); }}>×</button>
              </div>
            </div>
          ))}
        </div>
        <div className="section-chips dim">이미지는 이미지 입력으로, 문서는 추출한 텍스트를 합계 최대 12,000자까지 요청에 포함합니다. PDF는 앞 25쪽까지 확인합니다.</div>
        <label><input type="checkbox" checked={localAttachments} disabled={uploading} onChange={event => setLocalAttachments(event.target.checked)} /> 이번 첨부는 로컬 모델로만 검토</label>
        {pictures.length === 2 && <DraftPixelComparison before={pictures[0]} after={pictures[1]} />}
        {localAttachments && pictures.length > 1 && <p className="dim">로컬 모델이 시안 순서나 세부 표시를 혼동할 수 있습니다. 수정·승인 전에 첨부 원본과 대조하세요.</p>}
      </>}
      {fileError && <div className="section-chips" role="alert">{fileError}</div>}
      <div className="section-chips">
        <span role="status" aria-label="전송 전 작업 분류">
          {localAttachments && files.length ? "로컬 전용 · 사용할 수 없으면 대기" :
            previewKind ? `단순 작업 · ${simpleLabels[previewKind]} · 역할 설정에 따라 처리` :
            input.trim() ? "일반 요청 · 구독 사용 가능" : "입력하면 작업 분류가 표시됩니다."}
        </span>
        <details>
          <summary>단순 작업 선택·모델 확인</summary>
          <p>역할별 자동 배정에서는 단순 작업에 구독을 쓰지 않습니다. 구독으로 직접 지정하면 구독을 쓸 수 있습니다.</p>
          <button type="button" className="btn tiny" onClick={() => setAllocationAgent(activeAgent)}>이 역할의 모델 확인</button>
          {!previewKind && <div>
            <p>기존 입력은 본문으로 두고 첫 줄에 지시를 넣습니다. 전송 전에 수정할 수 있습니다.</p>
            {["요약해줘", "분류해줘", "서식을 정리해줘", "항목을 추출해줘"].map(command =>
              <button key={command} type="button" className="btn tiny" disabled={busy || uploading}
                onClick={() => setInput(command + "\n" + input)}>{command}</button>)}
          </div>}
        </details>
      </div>
      <label className="section-chips">
        <input type="checkbox" checked={multiline} onChange={event => {
          const enabled = event.target.checked;
          setMultiline(enabled);
          try { localStorage.setItem("ve-chat-multiline", enabled ? "1" : "0"); }
          catch { /* 저장소가 차단되면 현재 창에만 적용한다. */ }
        }} /> 여러 줄 작성 · {shortcut}
      </label>
      <div className="composer"
        onDragOver={e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
        onDrop={e => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          addFiles(Array.from(e.dataTransfer.files));
        }}>
        <input ref={picker} hidden type="file" multiple accept={CHAT_FILE_ACCEPT} aria-label="첨부할 파일 선택"
          onChange={e => {
            addFiles(Array.from(e.currentTarget.files ?? []));
            e.currentTarget.value = "";
          }} />
        <button type="button" className="btn small" disabled={!activeProject || busy || uploading}
          title="파일을 선택하거나 끌어오세요. 스크린샷은 입력창에 붙여넣을 수 있습니다."
          onClick={() => picker.current?.click()}>＋ 파일 첨부</button>
        <textarea
          value={input}
          disabled={uploading}
          aria-label={`${agent.name}에게 메시지 · ${shortcut}`}
          placeholder={`${agent.name}에게 메시지…`}
          onChange={(e) => setInput(e.target.value)}
          onPaste={e => {
            const pasted = Array.from(e.clipboardData.files);
            if (!pasted.length) return;
            e.preventDefault();
            addFiles(pasted);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.altKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (multiline && !e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            if (!e.repeat) void submit();
          }}
          rows={multiline ? 4 : 2}
        />
        <button className="btn primary" onClick={() => void submit()} disabled={uploading || busy || (!input.trim() && !files.length)}>
          {uploading ? "첨부 저장 중…" : busy ? "응답 대기…" : "전송 ➤"}
        </button>
      </div>
        </>
      )}
      {allocationAgent && <SubscriptionAllocation focusAgent={allocationAgent} onClose={() => {
        setAllocationAgent("");
        allocationTrigger.current?.focus();
      }} />}
    </section>
  );
}
