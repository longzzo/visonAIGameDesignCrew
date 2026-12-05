import { RegionReview } from "./RegionReview";
import { measurePixelChanges } from "../lib/pixel-changes";
import { useCallback, useEffect, useRef, useState } from "react";
import { FrameInvites, type GuestPoint } from "./FrameInvites";
import type { AssetBuildEvidence, AssetFrameReview } from "../../server/asset-store.mjs";

type PendingPoint = { variant: "A" | "B"; x: number; y: number };
type ReplyPreview = { previewKey: string; reviews: Array<Omit<AssetFrameReview, "at"> & { duplicate: boolean }> };

function percent(value: number) { return String(Math.round(value * 1000) / 10) + "%"; }
function position(value: number) { return Math.max(0, Math.min(1, value)); }

export function AssetFrameReview({ endpoint, evidence, labels, related, names, openComparison, initial, revision, busy, run, mutate }: {
  endpoint: string;
  evidence: AssetBuildEvidence;
  labels: Record<"A" | "B", string>;
  related: AssetBuildEvidence[];
  names: Record<string, string>;
  openComparison: (id: string) => void;
  initial?: AssetFrameReview[];
  revision: number;
  busy: boolean;
  run: (operation: () => Promise<void>) => Promise<void>;
  mutate: (action: string, fields: object) => Promise<void>;
}) {
  const [snapshot, setSnapshot] = useState({ revision, items: initial?.filter(item => item.evidenceId === evidence.id) ?? [] });
  const images = useRef<Partial<Record<"A" | "B", HTMLImageElement | null>>>({});
  const savedPins = useRef(new Map<string, HTMLButtonElement>());
  const [difference, setDifference] = useState<ReturnType<typeof measurePixelChanges> | null>(null);
  const [differenceError, setDifferenceError] = useState("");
  function compareFrames() {
    setDifferenceError("");
    if (difference) { setDifference(null); return; }
    try {
      const { A, B } = images.current;
      if (!A?.complete || !B?.complete) throw new Error("두 캡처가 로드된 뒤 다시 측정하세요.");
      setDifference(measurePixelChanges(A, B));
    } catch (error) {
      setDifferenceError(error instanceof Error ? error.message : "캡처를 비교할 수 없습니다.");
    }
  }
  const [point, setPoint] = useState<PendingPoint | null>(null);
  const [guest,setGuest] = useState<GuestPoint|null>(null);
  const [author, setAuthor] = useState("");
  const [frameDrafts, setFrameDrafts] = useState({ A: "", B: "" });
  const notes = point ? frameDrafts[point.variant] : "";
  function editFrame(variant: PendingPoint["variant"], text: string) {
    setFrameDrafts(previous => ({ ...previous, [variant]: text }));
  }
  const [focused, setFocused] = useState("");
  const [resolutionDrafts, setResolutionDrafts] = useState<Record<string, { notes: string; followUp: string }>>({});
  const { notes: response, followUp } = resolutionDrafts[focused] ?? { notes: "", followUp: "" };
  function editResolution(change: { notes?: string; followUp?: string }) {
    setResolutionDrafts(previous => ({ ...previous, [focused]: { ...(previous[focused] ?? { notes: "", followUp: "" }), ...change } }));
  }
  function clearResolution(id: string) {
    setResolutionDrafts(previous => { const remaining = { ...previous }; delete remaining[id]; return remaining; });
  }
  const [reply, setReply] = useState<{ name: string; inviteId?:string; raw: unknown; preview: ReplyPreview } | null>(null);
  const [acceptedBy, setAcceptedBy] = useState("");
  const pending = useRef<{ serialized: string; id: string } | null>(null);

  useEffect(() => {
    setSnapshot(previous => revision > previous.revision
      ? { revision, items: initial?.filter(item => item.evidenceId === evidence.id) ?? [] } : previous);
  }, [evidence.id, initial, revision]);

  const [syncUnavailable, setSyncUnavailable] = useState(false);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(endpoint + "&view=reviews", { signal });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "주석을 다시 읽지 못했습니다.");
    if (signal?.aborted) return;
    setSnapshot(previous => data.revision > previous.revision ? { revision: data.revision, items: data.reviews } : previous);
    setSyncUnavailable(false);
  }, [endpoint]);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const poll = async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        await refresh(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
      } catch {
        if (!controller.signal.aborted) setSyncUnavailable(true);
      } finally { pending = false; }
    };
    void poll();
    const timer = window.setInterval(poll, 4000);
    window.addEventListener("online", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("online", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refresh]);

  const submit = async () => {
    if (!point || !author.trim() || !notes.trim()) return;
    const draft = {
      ...point, evidenceId: evidence.id, frameHash: evidence.report.runs[point.variant === "A" ? "Run-A" : "Run-B"].screenshotSha256,
      author: author.trim(), notes: notes.trim(),
    };
    const serialized = JSON.stringify(draft);
    if (pending.current?.serialized !== serialized) pending.current = { serialized, id: crypto.randomUUID() };
    await mutate("add-frame-review", { ...draft, requestId: pending.current.id });
    setFocused("review-" + pending.current.id);
    pending.current = null;
    editFrame(point.variant, "");
    setPoint(null);
  };

  const active = snapshot.items.find(item => item.id === focused);
  const zoomPoint = point ?? active;
  const select = (id: string) => setFocused(id);
  const resolve = async () => {
    if (!active || !author.trim() || !response.trim()) return;
    await mutate("resolve-frame-review", { evidenceId: evidence.id, reviewId: active.id, author, notes: response, followUpEvidenceId: followUp || null });
    clearResolution(active.id);
  };
  const previewReply = async (file: File, inviteId?:string) => {
    setReply(null);
    if (file.size > 128 * 1024) throw new Error("답장 JSON은 128 KiB 이하여야 합니다.");
    let raw: unknown;
    try { raw = JSON.parse(await file.text()); }
    catch { throw new Error("올바른 답장 JSON 파일을 선택하세요."); }
    const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "preview-frame-reply", evidenceId: evidence.id, inviteId, reply: raw }) });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "검토 답장을 읽지 못했습니다.");
    setReply({ name: file.name, inviteId, raw, preview: data.preview });
  };
  const importReply = async () => {
    if (!reply || !acceptedBy.trim()) return;
    await mutate("import-frame-reply", { evidenceId: evidence.id, reply: reply.raw, inviteId:reply.inviteId, previewKey: reply.preview.previewKey, acceptedBy: acceptedBy.trim() });
    setReply(null);
  };

  return <>
    {guest && <p role="status">◎ {guest.label} · 빌드 {guest.variant} · 가로 {percent(guest.x)} 세로 {percent(guest.y)}</p>}
    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 16 }}>
      {(["A", "B"] as const).map(variant => <figure key={variant} style={{ margin: 0, minWidth: 0 }}>
        <figcaption>{variant === "A" ? "빌드 A · 기준본" : "빌드 B · 리터치본"} · {labels[variant]}</figcaption>
        <div style={{ position: "relative" }}>
          <button type="button" disabled={busy} aria-label={variant + " 화면에 주석 위치 지정"} style={{
            display: "block", width: "100%", padding: 0, border: 0, background: "transparent", cursor: "crosshair",
          }} onClick={event => {
            const box = event.currentTarget.getBoundingClientRect();
            setPoint(event.detail === 0 ? { variant, x: .5, y: .5 } : {
              variant, x: position((event.clientX - box.left) / box.width), y: position((event.clientY - box.top) / box.height),
            });
          }}>
            <img ref={node => { images.current[variant] = node; }} alt={variant === "A" ? "기준본 Windows 캡처" : "리터치본 Windows 캡처"} src={endpoint + "&view=" + variant}
              style={{ display: "block", width: "100%", height: "auto" }} />
          </button>
          {variant === "B" && difference && difference.count > 0 && <svg
            viewBox={`0 0 ${difference.imageWidth} ${difference.imageHeight}`}
            className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
            <rect x={difference.left} y={difference.top} width={difference.width} height={difference.height}
              fill="none" stroke="white" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <rect x={difference.left} y={difference.top} width={difference.width} height={difference.height}
              fill="none" stroke="black" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          </svg>}
          {snapshot.items.map((item, index) => item.variant === variant && <button key={item.id} type="button"
            ref={node => { if (node) savedPins.current.set(item.id, node); else savedPins.current.delete(item.id); }}
            aria-label={"주석 " + (index + 1) + " · " + item.author} aria-pressed={focused === item.id} onClick={() => select(item.id)}
            style={{ position: "absolute", left: percent(item.x), top: percent(item.y), transform: "translate(-50%, -50%)",
              borderRadius: "50%", width: 28, height: 28, border: focused === item.id ? "2px solid white" : "1px solid white",
              background: item.resolution ? "#368079" : "#593bd0", color: "white", fontWeight: 700 }}>{index + 1}</button>)}
          {guest?.variant === variant && <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-label="검토자 위치">
            <circle cx={percent(guest.x)} cy={percent(guest.y)} r="15" fill="none" stroke="#124858" strokeWidth="6"/>
            <circle cx={percent(guest.x)} cy={percent(guest.y)} r="15" fill="none" stroke="#48efff" strokeWidth="3"/>
          </svg>}
          {point?.variant === variant && <span aria-hidden="true" style={{ position: "absolute", left: percent(point.x), top: percent(point.y),
            transform: "translate(-50%, -50%)", color: "#fff6b0", fontSize: 27, pointerEvents: "none" }}>+</span>}
          {reply?.preview.reviews.map(item => item.variant === variant && !item.duplicate && <span key={item.id} aria-hidden="true"
            style={{ position: "absolute", left: percent(item.x), top: percent(item.y), transform: "translate(-50%, -50%)",
              borderRadius: "50%", padding: "1px 7px", background: "#f4ce78", color: "#1c2232", pointerEvents: "none" }}>+</span>)}
        </div>
        <p style={{ overflowWrap: "anywhere" }}>빌드 ID {evidence.report.builds[variant].BuildGUID}</p>
      </figure>)}
    </div>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      <button type="button" className="btn" aria-pressed={!!difference} onClick={compareFrames}>
        {difference ? "변경 영역 숨기기" : "두 캡처의 변경 영역 측정"}
      </button>
      <a className="btn" href={endpoint + "&view=report"} target="_blank" rel="noreferrer">검증 보고서 JSON 열기</a>
      <button className="btn" type="button" disabled={busy} onClick={() => void run(refresh)}>주석 새로고침</button>
      {syncUnavailable && <span role="status">주석 연결을 확인하고 있습니다. 마지막으로 받은 의견을 표시합니다.</span>}
    </div>
    {differenceError && <p role="alert">{differenceError}</p>}
    {difference && <p role="status">변경된 화면 픽셀 {difference.count.toLocaleString("ko-KR")}개
      {" · "}{difference.imageWidth}×{difference.imageHeight} 화면의 {(difference.count / (difference.imageWidth * difference.imageHeight)).toLocaleString("ko-KR", {style: "percent", maximumFractionDigits: 2})}
      {difference.count > 0 && ` · 좌상단 (${difference.left}, ${difference.top})부터 ${difference.width}×${difference.height}픽셀 범위`}</p>}
    {difference && difference.count > 0 && <details>
      <summary>변경 영역만 확대해서 비교</summary>
      <p>주석을 남길 위치를 선택하세요. 키보드로 선택하면 확대 영역의 중심에 표시합니다.</p>
      <div data-frame-zoom role="group" aria-label="변경 영역 확대 비교" className="grid grid-cols-2 gap-4">
        {(["A", "B"] as const).map(variant => <figure key={variant} className="m-0 min-w-0">
          <figcaption>{variant === "A" ? "기준본 A" : "리터치본 B"} · {labels[variant]}</figcaption>
          <button type="button" disabled={busy} className="block w-full cursor-crosshair border-0 bg-transparent p-0"
            aria-label={variant + " 확대 영역에 주석 위치 지정"} onClick={event => {
              const matrix = event.currentTarget.querySelector("svg")?.getScreenCTM();
              if (!matrix) return;
              const { x, y } = event.detail ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
                : { x: difference.left + difference.width / 2, y: difference.top + difference.height / 2 };
              if (x < difference.left || y < difference.top || x > difference.left + difference.width || y > difference.top + difference.height) return;
              setPoint({ variant, x: x / difference.imageWidth, y: y / difference.imageHeight });
            }}>
            <svg width={difference.width} height={difference.height} className="block h-auto max-h-80 w-full" aria-hidden="true"
              viewBox={`${difference.left} ${difference.top} ${difference.width} ${difference.height}`}>
              <svg x={difference.left} y={difference.top} width={difference.width} height={difference.height} overflow="hidden">
                <image x={-difference.left} y={-difference.top} width={difference.imageWidth} height={difference.imageHeight} href={endpoint + "&view=" + variant} />
              </svg>
              {zoomPoint?.variant === variant && <g transform={`translate(${zoomPoint.x * difference.imageWidth} ${zoomPoint.y * difference.imageHeight})`}>
                <circle r="6" fill="none" stroke="black" strokeWidth="4" vectorEffect="non-scaling-stroke" />
                <circle r="6" fill="none" stroke="white" strokeWidth="2" vectorEffect="non-scaling-stroke" />
              </g>}
            </svg>
          </button>
        </figure>)}
      </div>
    </details>}
    <details className="orch-card card-output">
      <summary>팀 검토 · 초대와 파일</summary>
      <div className="flex flex-wrap gap-2">
        {([["A", "기준 A"], ["B", "리터치 B"], ["restored", "A 재실행"]] as const).map(([view, label]) =>
          <a key={view} className="btn" href={endpoint + "&download=1&view=" + view}
            download>{label} PNG 저장</a>)}
      </div>
      <p>선택한 A/B 캡처를 HTML로 내려받으세요. 상대는 브라우저에서 열어 주석을 적고 답장 JSON을 돌려줄 수 있습니다.</p>
      <a className="btn" href={endpoint + "&view=review-packet"}>A/B 팀 검토 파일 내려받기</a>
      <FrameInvites key={endpoint} endpoint={endpoint} busy={busy} run={run} preview={previewReply} point={zoomPoint} onGuestPoint={setGuest} />
      <label>검토 답장 JSON <input type="file" aria-label="검토 답장 JSON" accept=".json,application/json" disabled={busy}
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void run(() => previewReply(file)); }} /></label>
      {reply && <fieldset className="knowledge-form" disabled={busy}>
        <legend>답장 주석 미리보기</legend>
        {reply.inviteId && <p>초대 {reply.inviteId.slice(0,8)} · 초대 이름과 식별자가 대장에 남습니다. 작성자 이름은 본인 기입입니다.</p>}
        <p>{reply.name} · {reply.preview.reviews.length}건</p>
        <ul>{reply.preview.reviews.map(item => <li key={item.id}>
          {item.variant} · {percent(item.x)}, {percent(item.y)} · {item.author} · {item.duplicate ? "이미 저장됨" : "새 주석"}
          <p style={{ whiteSpace: "pre-wrap" }}>{item.notes}</p>
        </li>)}</ul>
        <label>가져오기 담당자 <input className="onb-key" aria-label="가져오기 담당자" maxLength={80} value={acceptedBy} onChange={event => setAcceptedBy(event.target.value)} /></label>
        <div className="knowledge-actions">
          <button className="btn primary" type="button" disabled={!acceptedBy.trim() || reply.preview.reviews.every(item => item.duplicate)} onClick={() => void run(importReply)}>확인한 답장 가져오기</button>
          <button className="btn" type="button" onClick={() => setReply(null)}>미리보기 닫기</button>
        </div>
      </fieldset>}
    </details>
    <p className="dim">화면을 클릭하면 같은 위치의 명암과 윤곽을 비교하고 주석을 남길 수 있습니다. 키보드로 화면 버튼을 누르면 중앙에서 시작합니다.</p>
    {(point || active && !active.resolution) && <label>검토자 표시 이름
      <input className="onb-key" maxLength={80} disabled={busy} value={author} onChange={event => setAuthor(event.target.value)} />
    </label>}
    {point && <fieldset className="knowledge-form" disabled={busy}>
      <legend>빌드 {point.variant}에 주석 남기기 · {labels[point.variant]}</legend>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        {(["x", "y"] as const).map(axis => <label key={axis}>{axis === "x" ? "가로 위치 (%)" : "세로 위치 (%)"}
          <input type="number" className="onb-key" min={0} max={100} step={.1} value={Math.round(point[axis] * 1000) / 10}
            onChange={event => { if (event.target.value !== "") setPoint({ ...point, [axis]: position(Number(event.target.value) / 100) }); }} />
        </label>)}
      </div>
      <RegionReview images={images.current} x={point.x} y={point.y} notes={notes} append={text=>editFrame(point.variant,text)} />
      <label>프레임 검토 메모<textarea className="onb-key" value={notes} maxLength={1200} onChange={event => editFrame(point.variant, event.target.value)} /></label>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <button className="btn primary" type="button" disabled={!author.trim() || !notes.trim()} onClick={() => void run(submit)}>프레임 주석 저장</button>
        <button className="btn" type="button" onClick={() => setPoint(null)}>위치 선택 취소</button>
      </div>
    </fieldset>}
    {snapshot.items.length > 0 && <div className="knowledge-form" aria-label="프레임 주석 목록">
      {snapshot.items.map((item, index) => <button key={item.id} type="button" className="btn" aria-pressed={focused === item.id}
        onClick={() => select(item.id)}>{index + 1}. {item.variant} · {item.author} · {item.resolution ? "처리 완료" : "검토 대기"}</button>)}
      {active && <section className="knowledge-form" aria-label="선택한 프레임 주석">
        <strong>{active.author} · 빌드 {active.variant} · {percent(active.x)}, {percent(active.y)}</strong>
        <button type="button" className="btn" onClick={() => {
          const pin = savedPins.current.get(active.id);
          pin?.focus({ preventScroll: true });
          pin?.scrollIntoView({ block: "center", inline: "nearest" });
        }}>캡처에서 주석 위치 보기</button>
        {active.replySource && <p>{active.replySource.invite ? "초대 답장 · "+active.replySource.invite.label+" · "+active.replySource.invite.id.slice(0,8) : "파일 답장 또는 초대 미기록"} · 가져온 사람 {active.replySource.acceptedBy}</p>}
        <p style={{ whiteSpace: "pre-wrap" }}>{active.notes}</p>
        {active.resolution ? <>
          <p style={{ whiteSpace: "pre-wrap" }}>처리 · {active.resolution.author} · {active.resolution.notes}</p>
          {response.trim() && <fieldset className="knowledge-form">
            <legend>작성 중이던 처리 근거</legend>
            <p>이 주석에 처리 기록이 등록되었습니다. 작성하던 내용을 같은 위치의 새 주석으로 이어갈 수 있습니다.</p>
            <textarea aria-label="작성 중이던 처리 근거" className="onb-key" readOnly value={response} />
            <button type="button" className="btn" disabled={busy || !!point || !!frameDrafts[active.variant]} onClick={() => {
              setPoint({ variant: active.variant, x: active.x, y: active.y });
              editFrame(active.variant, response);
              clearResolution(active.id);
            }}>같은 위치에 새 주석 작성</button>
          </fieldset>}
          {active.resolution.followUpEvidenceId && <button type="button" className="btn"
            onClick={() => { if (active.resolution?.followUpEvidenceId) openComparison(active.resolution.followUpEvidenceId); }}>
            후속 비교 열기 · {names[active.resolution.followUpEvidenceId]}
          </button>}
        </> : <fieldset className="knowledge-form" disabled={busy}>
          <legend>검토 의견 처리</legend>
          <label>처리 근거<textarea className="onb-key" value={response} maxLength={1200} onChange={event => editResolution({ notes: event.target.value })} /></label>
          {related.length > 0 && <label>후속 빌드 비교<select className="knowledge-title" value={followUp} onChange={event => editResolution({ followUp: event.target.value })}>
            <option value="">선택 안 함</option>
            {related.map(item => <option value={item.id} key={item.id}>{names[item.id]}</option>)}
          </select></label>}
          <button className="btn" type="button" disabled={!author.trim() || !response.trim()} onClick={() => void run(resolve)}>처리 기록 저장</button>
        </fieldset>}
      </section>}
    </div>}
  </>;
}
