import {LocalPsdReview} from "./LocalPsdReview";
import {PsdReview} from "./PsdReview";
import { ArtReportReceipt, openArtReport } from "./ArtReportReceipt";
import { AGENTS } from "../lib/agents";
import { chatFileEndpoint, type ChatFile } from "../../shared/chat-files";
import { meshReworkRequests } from "../../shared/mesh-rework";
import { pendingRestoreEvent } from "../../shared/asset-restore-review";
import { originLabels as origins, recordedAiSource, traceAssetVersions } from "../../shared/asset-origin";
import { assetLicense, fileLicenseStatus, licenseLabels } from "../../shared/asset-license";
import { requestLines, requestReviewLabel, approvalBlockReason, alphaSummary, approvalBeforeRestore, assetVersionCsv, assetReviewReport, candidateLabel, candidateBuildComparisons, candidateTransfers, versionComments, commentRecordedAt, reviewSourceLabel, transferLoadingSummary } from "../lib/asset-review-report";
import { Markdown } from "./Markdown";
import { useVE } from "../store";
import { downloadBlob, downloadReport, saveReportWithReceipt, type ReportVaultReceipt } from "../lib/reports";
import { MAX_RETOUCHES } from "../../shared/asset-capacity";
import { lazy, Suspense, useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { AssetContrastReview } from "./AssetContrastReview";
import { ArtistExchange } from "./ArtistExchange";
import type { AssetEditableSource, AssetImage, AssetRecord } from "../../server/asset-store.mjs";

const MeshPreview = lazy(() => import("./AssetMeshPreview").then(module => ({ default: module.AssetMeshPreview })));

function MeshDecision({ source, last, busy, save, focus }: { source: AssetEditableSource; last?: AssetRecord["history"][number];
  busy: boolean; save: (fields: object) => void; focus: boolean }) {
  const panel = useRef<HTMLFieldSetElement>(null);
  useEffect(() => { if (focus) panel.current?.focus(); }, [focus]);
  const [author, setAuthor] = useState("");
  const [notes, setNotes] = useState("");
  const [meshOrigin, setMeshOrigin] = useState<keyof typeof origins>(last?.meshProvenance?.origin ?? "unknown");
  const [meshLicense, setMeshLicense] = useState<keyof typeof licenseLabels>(last?.meshProvenance?.license ?? "unknown");
  const [basis, setBasis] = useState(last?.meshProvenance?.notes ?? "");
  const needsBasis = (meshOrigin !== "unknown" || meshLicense !== "unknown") && !basis.trim();
  const decide = (decision: "approved" | "rejected") => save({ candidateId: source.candidateId, meshHash: source.sha256, author, notes, decision, meshProvenance: { origin: meshOrigin, license: meshLicense, notes: basis } });
  return <fieldset ref={panel} tabIndex={-1} className="knowledge-form" disabled={busy}>
    <legend>메시 검토 · {source.name}</legend>
    <p>{last ? `${last.decision === "approved" ? "메시 승인" : "메시 반려"} · ${last.author} · ${last.notes}` : "메시 검토 대기"}</p>
    <label>OBJ 제작 경위<select value={meshOrigin} onChange={event => setMeshOrigin(event.target.value as keyof typeof origins)}>{Object.entries(origins).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    <label>OBJ 상업 사용권<select value={meshLicense} onChange={event => setMeshLicense(event.target.value as keyof typeof licenseLabels)}>{Object.entries(licenseLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    <label>OBJ 출처·사용권 근거<textarea value={basis} maxLength={1200} onChange={event => setBasis(event.target.value)} /></label>
    <label>메시 검토자<input value={author} maxLength={80} onChange={event => setAuthor(event.target.value)} /></label>
    <label>메시 검토 근거<textarea value={notes} maxLength={1200} onChange={event => setNotes(event.target.value)} /></label>
    <div className="flex gap-2">
      <button className="btn" disabled={needsBasis || !author.trim() || !notes.trim()} onClick={() => decide("approved")}>메시 승인</button>
      <button className="btn" disabled={needsBasis || !author.trim() || !notes.trim()} onClick={() => decide("rejected")}>메시 반려</button>
    </div>
  </fieldset>;
}

function MeshReview({ record, after, before }: { record: AssetRecord; after: AssetEditableSource; before?: AssetEditableSource }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{before ? "3D 메시 수정 전후 비교" : "3D 메시 형태 보기"}</summary>
    {open && <Suspense fallback={<p role="status">3D 보기를 여는 중…</p>}><MeshPreview
      key={JSON.stringify([record.project, record.id, after.candidateId, after.sha256, before?.candidateId, before?.sha256])}
      record={record} after={after} before={before} /></Suspense>}
  </details>;
}

function EditableSourceDownload({ source, url }: { source: AssetEditableSource; url: string }) {
  const [result, setResult] = useState("");
  const request = useRef(0);
  async function compare(file?: File) {
    const ticket = ++request.current;
    if (!file) { setResult(""); return; }
    if (file.size !== source.bytes) { setResult(file.name + " · 원본과 크기가 다릅니다."); return; }
    setResult("파일을 대조하고 있습니다…");
    try {
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      if (ticket === request.current) setResult(file.name + (hash === source.sha256
        ? " · 이 버전의 편집 원본과 일치합니다." : " · 원본과 내용이 다릅니다."));
    } catch {
      if (ticket === request.current) setResult("파일을 대조할 수 없습니다. PC 앱에서 파일을 다시 선택하세요.");
    }
  }
  return <fieldset className="knowledge-form">
    <legend>이 버전의 편집 원본</legend>
    <p><a className="btn" href={url} download={source.name}>편집 원본 다운로드</a>{" "}
      {source.name} · {source.bytes.toLocaleString("ko-KR")}바이트</p>
    <label>내 PC의 편집 원본과 대조<input type="file" accept={source.name.toLowerCase().endsWith(".obj") ? ".obj" : ".psd"} onChange={event => void compare(event.target.files?.[0])} /></label>
    <output aria-live="polite">{result}</output>
  </fieldset>;
}

function commentList(comments: AssetRecord["history"]) {
  return comments.map((event, index) => {
    const at = commentRecordedAt(event.at);
    return <p key={index}><strong>{reviewSourceLabel(event.source)} · {event.author}</strong>{" · "}
      {at ? <time dateTime={at}>{new Date(at).toLocaleString("ko-KR")}</time> : "시각 미기록"}
      <br /><span className="whitespace-pre-wrap">{event.notes}</span></p>;
  });
}

function ParentComments({comments, title}: {comments: AssetRecord["history"]; title: string}) {
  return comments.length ? <details><summary>{title} ({comments.length})</summary>{commentList(comments)}</details> : null;
}

function rejectionAt(history: AssetRecord["history"], candidateId: string, end = history.length) {
  for (let i = end - 1; i >= 0; i--) {
    const event = history[i];
    if (event.action === "restored_requires_review") break;
    if (event.candidateId !== candidateId) continue;
    if (event.action === "approved") break;
    if (event.action === "retouch_rejected") return event.notes;
  }
}

function preview(record: AssetRecord, image: AssetImage, label: string) {
  const version = candidateLabel(record, image.id);
  return <figure className="m-0 min-w-0">
    <figcaption className="mb-2 break-words font-semibold">{label} · {version}
      {image.id === record.approval?.candidateId && label !== "현재 승인본" && " · 현재 승인본"}</figcaption>
    <img data-pixel={image.raster.width<=128 && image.raster.height<=128 ? "" : undefined} className="block h-44 w-full bg-slate-500/15 object-contain" src={"data:" + image.raster.mime + ";base64," + image.base64} alt={label + " " + version} />
    <p>{image.raster.width}×{image.raster.height} · {(image.retouch ? "리터치 · " : "") + origins[image.origin ?? "unknown"]}</p>
    <p>{alphaSummary(image.raster)}</p>
    <p>출처 {image.provenance.source || "미기록"} · {image.provenance.tool}</p>
    <p>사용권 {licenseLabels[fileLicenseStatus(image.provenance.licenseStatus)]} · {image.provenance.licenseNotes || "근거 미입력"}</p>
  </figure>;
}

function RetouchWipe({ before, after, leftLabel = "수정 전" }: { before: AssetImage; after: AssetImage; leftLabel?: string }) {
  const id = useId().replace(/:/g, "");
  const [open, setOpen] = useState(false);
  const [percent, setPercent] = useState(50);
  const [nativeSize, setNativeSize] = useState(false);
  const { width, height } = before.raster;
  const sameAspect = width * after.raster.height === height * after.raster.width;
  const split = width * percent / 100;
  function move(event: PointerEvent<SVGSVGElement>) {
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    setPercent(Math.max(0, Math.min(100, Math.round(point.x * 100 / width))));
  }
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>같은 위치에서 수정 전후 비교</summary>
    {open && (!sameAspect
      ? <p>가로세로 비율이 다릅니다. 위의 나란히 보기에서 각 이미지의 전체 구도를 확인하세요.</p>
      : <>
        {width !== after.raster.width && <p>비교를 위해 수정 후 이미지({after.raster.width}×{after.raster.height})를 {leftLabel} 크기({width}×{height})에 맞춰 표시합니다.</p>}
        <p>왼쪽은 {leftLabel}, 오른쪽은 수정 후입니다. 경계를 드래그하거나 아래 슬라이더를 조절하세요.</p>
        <label><input type="checkbox" checked={nativeSize} onChange={event => setNativeSize(event.target.checked)} /> 기준 이미지 크기로 보기 ({width}×{height})</label>
        <div className="max-h-96 min-w-0 overflow-auto" role="region" tabIndex={nativeSize ? 0 : undefined} aria-label="리터치 비교 화면">
        <svg width={nativeSize ? width : "100%"} height={nativeSize ? height : 320} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="리터치 경계 비교"
          className={nativeSize ? "block max-w-none touch-none cursor-ew-resize" : "block touch-none cursor-ew-resize"} onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId); move(event);
          }} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event); }}>
          <defs>
            <clipPath id={id + "-before"}><rect width={split} height={height} /></clipPath>
            <clipPath id={id + "-after"}><rect x={split} width={width - split} height={height} /></clipPath>
          </defs>
          <image width={width} height={height} clipPath={`url(#${id}-before)`} href={`data:${before.raster.mime};base64,${before.base64}`} />
          <image width={width} height={height} clipPath={`url(#${id}-after)`} href={`data:${after.raster.mime};base64,${after.base64}`} />
          {percent > 0 && percent < 100 && <line x1={split} x2={split} y2={height} stroke="white" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
        </svg></div>
        <label>{leftLabel} 영역 <input type="range" min={0} max={100} value={percent} onChange={event => setPercent(Number(event.target.value))} /> {percent}%</label>
        <div role="group" aria-label="비교 영역 빠른 선택" className="flex flex-wrap gap-2">
          <button type="button" className="btn" aria-pressed={percent === 100} onClick={() => setPercent(100)}>{leftLabel}만 보기</button>
          <button type="button" className="btn" aria-pressed={percent === 50} onClick={() => setPercent(50)}>절반씩 비교</button>
          <button type="button" className="btn" aria-pressed={percent === 0} onClick={() => setPercent(0)}>수정 후만 보기</button>
        </div>
      </>)}
  </details>;
}

function VersionComparison({ record, parent, selected, baseline, onBaseline, busy, run }: { record: AssetRecord; parent: AssetImage; selected: AssetImage; baseline: AssetImage; onBaseline: (id: string) => void;
  busy: boolean; run: (operation: () => Promise<void>) => Promise<void> }) {
  const alternatives = record.candidates.filter(image => image.id !== selected.id);
  const copies = candidateTransfers(record, selected);
  const comparisons = candidateBuildComparisons(record, selected.id);
  return <div className="grid gap-3">
    {alternatives.length > 1 && <label>화면 비교 기준<select className="knowledge-title" value={baseline.id} onChange={event => onBaseline(event.target.value)}>
      {alternatives.map(image => <option key={image.id} value={image.id}>{candidateLabel(record, image.id)}
        {image.id === parent.id && " · 제출 당시 기준"}{image.id === record.approval?.candidateId && " · 현재 승인본"}</option>)}
    </select></label>}
    <div className="version-pair grid grid-cols-2 gap-4">{preview(record, baseline, baseline.id === parent.id ? "수정 전" : "비교 기준")}{preview(record, selected, "수정 후")}</div>
    <button type="button" className="btn small" onClick={()=>window.dispatchEvent(new CustomEvent("ve:gemini",{
      detail:[baseline,selected].map(image=>({name:candidateLabel(record,image.id),mime:image.raster.mime,data:image.base64}))
    }))}>두 시안 Gemini 검토 준비</button>
    {copies.length ? <details>
      <summary>선택한 리터치본의 Unity 전달 기록 · {copies.length}회</summary>
      <ol>{copies.slice().reverse().map((copy, index) => <li key={index}>
        <time dateTime={new Date(copy.at).toISOString()}>{new Date(copy.at).toLocaleString("ko-KR")}</time>
        <div className="break-all">프로젝트 · {copy.workdir}</div>
        <div className="break-all">파일 · {copy.imagePath}</div>
        <p>{transferLoadingSummary(record, copy)}</p>
      </li>)}</ol>
    </details> : <p>선택한 리터치본의 Unity 전달 기록이 없습니다.</p>}
    {comparisons.length ? <details>
      <summary>이 시안이 포함된 Windows 실행 화면 · {comparisons.length}건</summary>
      <ul>{comparisons.slice().reverse().map(item => <li key={item.id}>
        <button className="btn" onClick={() => {
          const target = document.getElementById(`asset-build-${record.id}-${item.id}`);
          if (target instanceof HTMLDetailsElement) {
            target.open = true;
            target.querySelector("summary")?.focus();
            target.scrollIntoView({ block: "start" });
          }
        }}>{item.candidateIds.B === selected.id ? "리터치 B" : "기준 A"}로 사용 · {candidateLabel(record, item.candidateIds.A)} → {candidateLabel(record, item.candidateIds.B)} · {new Date(item.at).toLocaleString("ko-KR")}</button>
      </li>)}</ul>
    </details> : <p>이 시안과 연결된 Windows 실행 화면이 없습니다.</p>}
    <RetouchWipe key={baseline.id} before={baseline} after={selected} leftLabel={baseline.id === parent.id ? "수정 전" : "비교 기준"} />
    <AssetContrastReview key={record.revision + "/" + baseline.id} record={record} before={baseline} after={selected} busy={busy} run={run} />
    {baseline.id !== parent.id && <p>AI 검토는 제출 당시 기준인 {candidateLabel(record, parent.id)}과 비교합니다.</p>}
  </div>;
}

function RestoreApproval({ record, candidates, current, busy, restore }: {
  record: AssetRecord;
  candidates: AssetImage[]; current: AssetImage | undefined; busy: boolean;
  restore: (candidateId: string, notes: string, author?: string) => Promise<void>;
}) {
  const [id, setId] = useState("");
  const [notes, setNotes] = useState("");
  const [restoreAuthor, setRestoreAuthor] = useState("");
  const [confirmedRevision, setConfirmedRevision] = useState<number | null>(null);
  const confirmed = confirmedRevision === record.revision;
  const target = candidates.find(image => image.id === id);
  const license = target && assetLicense(record, target);
  const blockedReason = target && license && approvalBlockReason(target, license.status);
  useEffect(() => {
    if (!id || target) return;
    setId("");
    setNotes("");
    setConfirmedRevision(null);
  }, [id, target]);
  return <fieldset className="knowledge-form" disabled={busy}>
    <legend>이전 승인본 복원</legend>
    <p>복원하면 대장의 현재 승인본이 바뀝니다. 복원한 파일을 Unity 프로젝트로 복사하려면 ‘승인 시안 → Unity 가져오기’에서 대상 폴더를 선택하세요.</p>
    <label>복원할 버전<select className="knowledge-title" value={target?.id ?? ""} onChange={event => {
      setId(event.target.value); setRestoreAuthor(""); setNotes(""); setConfirmedRevision(null);
    }}>
      <option value="">선택</option>
      {candidates.map(image => <option key={image.id} value={image.id}>{candidateLabel(record, image.id)}</option>)}
    </select></label>
    {target && <>
      {current && preview(record, current, "현재 승인본")}
      {preview(record, target, "복원할 승인본")}
      {license && <p>복원본의 기준 버전 포함 사용권 · {licenseLabels[license.status]}
        {license.source && license.source.id !== target.id && <> · 기준 파일 {candidateLabel(record, license.source.id)}</>}
      </p>}
      {blockedReason && <p role="status">복원 보류 · {blockedReason}</p>}
      {current && <RetouchWipe key={target.id} before={current} after={target} />}
      <label>복원 검토자 이름 (선택)<input maxLength={80} value={restoreAuthor} onChange={event => { setRestoreAuthor(event.target.value); setConfirmedRevision(null); }} /></label>
      <label>복원 이유<textarea className="onb-key" value={notes} maxLength={2000} onChange={event => {
        setNotes(event.target.value); setConfirmedRevision(null);
      }} /></label>
      {confirmedRevision !== null && !confirmed && <p role="status">에셋 기록이 갱신됐습니다. 복원 이유를 유지했습니다. 현재 승인본과 복원할 버전을 다시 확인해 주세요.</p>}
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmedRevision(event.target.checked ? record.revision : null)} />
        복원할 승인본의 화면·용도·규격·사용권을 확인했습니다.</label>
      <button className="btn" disabled={!!blockedReason || !confirmed || !notes.trim()} onClick={() => void restore(target.id, notes, restoreAuthor.trim() || undefined)}>선택한 버전 복원</button>
    </>}
  </fieldset>;
}

function RestoreComparison({ before, after, record }: { before?: AssetImage; after: AssetImage; record: AssetRecord }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>승인본 복원 전후 비교</summary>
    {open && <>
      <div className="grid gap-3 sm:grid-cols-2">
        {before ? preview(record, before, "복원 직전 승인본") : <p>복원 직전 승인본의 이미지 기록이 없습니다.</p>}
        {preview(record, after, "복원한 승인본")}
      </div>
      {before && <RetouchWipe before={before} after={after} leftLabel="복원 직전 승인본" />}
    </>}
  </details>;
}

function encodeUpload(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("선택한 파일을 열 수 없습니다."));
    reader.readAsDataURL(file);
  });
}

function LocalArtReview({ project, record, image, saving, save }: {
  project: string; record: AssetRecord; image: AssetImage; saving: boolean; save: (fields: object) => void;
}) {
  const [result, setResult] = useState<{ model: string; text: string } | null>(null);
  const [error, setError] = useState("");
  const saved = result && record.history.some(event => ["source_comment", "retouch_comment"].includes(event.action) && event.candidateId === image.id
    && event.source === "local_ai" && event.author === result.model && event.notes === result.text);
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const compare = async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setResult(null); setError("");
    try {
      const response = await fetch("/api/asset-pipeline?" + new URLSearchParams({ project }), {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ action: "compare-local-art", id: record.id, candidateId: image.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "시안을 비교할 수 없습니다.");
      setResult({ model: data.model.trim(), text: data.text.trim() });
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "로컬 모델 연결을 확인하세요.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return <div><button type="button" className="btn" disabled={busy} onClick={() => void compare()}>
    {busy ? "시안 비교 중…" : "로컬 AI로 수정 전후 비교"}</button>
    {error && <p role="alert">{error}</p>}
    {result && <><p>모델의 관찰 의견입니다. 색상은 두 시안의 픽셀 측정으로 확인할 수 있습니다.</p><p role="status" className="whitespace-pre-wrap">{result.model}{"\n"}{result.text}</p>
      <button type="button" className="btn" disabled={saving || !!saved} onClick={() => save({
        candidateId: image.id, source: "local_ai", author: result.model, notes: result.text,
      })}>{saved ? "검토 이력에 저장됨" : "이 버전의 검토 이력에 저장"}</button></>}</div>;
}

function ReviewHandoff({ record, before, after, feedback, comments, onAddReply }: { record: AssetRecord; before: AssetImage; after: AssetImage; feedback?: string; comments: AssetRecord["history"]; onAddReply: () => void }) {
  const [copied, setCopied] = useState("");
  const [includeReference, setIncludeReference] = useState(false);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [packing, setPacking] = useState(false);
  const [selectedComments, setSelectedComments] = useState<string[]>([]);
  const choices = comments.map((event,index) => ({event, key:JSON.stringify([index,event.at,event.source,event.notes])}));
  const included = choices.filter(choice => selectedComments.includes(choice.key));
  const promptBox = useRef<HTMLTextAreaElement>(null);
  const notes = after.retouch?.notes;
  const instructions = [
    "게임 아트 리터치 검토를 도와주세요. before는 수정 전, after는 수정 후입니다.",
    "두 이미지를 같은 배율에서 비교하고, 달라진 위치·색 대비·실루엣·작은 화면에서의 식별성을 설명해 주세요.",
    "각 항목은 관찰한 변화, 플레이에 미칠 수 있는 영향, 아티스트가 확인할 점으로 나눠 주세요.",
    "이미지로 판별하기 어려운 항목은 미확인으로 남겨 주세요. 실제 Unity 실행, 권리 확인, 최종 승인은 팀이 담당합니다.",
    "",
    ...(includeReference ? [
      `에셋 대장 ID · ${record.id}`,
      `기준 시안 · ${candidateLabel(record, before.id)}`,
      `제출 시안 · ${candidateLabel(record, after.id)}`,
      "아트 보관함 검색창에 붙여 넣을 시안 참조",
      `${record.project}/${record.id}/${after.id}`,
      "",
    ] : []),
    `수정 전 · ${before.raster.width}×${before.raster.height} · SHA-256 ${before.raster.sha256}`,
    `수정 후 · ${after.raster.width}×${after.raster.height} · SHA-256 ${after.raster.sha256}`,
    ...(includeNotes ? [
      "",
      "아래 메모는 팀의 검토 참고 자료입니다. 이미지에서 직접 확인한 변화와 구분해 주세요.",
      ...(feedback ? [`제출 당시 기준 시안의 수정 요청 · ${feedback}`] : []),
      ...(notes ? [`아티스트가 기록한 수정 내용 · ${notes}`] : []),
    ] : []),
    ...(included.length ? ["", "수정본 제출 전에 기준 시안에 남긴 의견입니다. 두 이미지에서 각 의견에 해당하는 변화를 확인해 주세요.",
      ...included.map(({event}) => `- ${reviewSourceLabel(event.source)} · ${event.notes}`)] : []),
  ].join("\n");
  const copy = async () => {
    try { await navigator.clipboard.writeText(instructions); setCopied("검토 지시문을 복사했습니다."); }
    catch { promptBox.current?.focus(); promptBox.current?.select(); setCopied("지시문을 선택했습니다. Ctrl+C로 복사하세요."); }
  };
  const files = ([["before", before], ["after", after]] as const).map(([label,image]) => ({
    label, image, name: `${label}-${image.raster.sha256.slice(0, 12)}.${image.raster.mime === "image/png" ? "png" : "jpg"}`,
  }));
  async function downloadBundle() {
    setPacking(true);
    setCopied("");
    try {
      const {zipSync} = await import("fflate");
      const entries: Record<string,Uint8Array> = {"검토 지시문.txt":new TextEncoder().encode(instructions)};
      for (const {name,image} of files) entries[name] = Uint8Array.from(atob(image.base64), char=>char.charCodeAt(0));
      const bytes = new Uint8Array(zipSync(entries,{level:0}));
      downloadBlob(new Blob([bytes],{type:"application/zip"}), `리터치-검토-${after.raster.sha256.slice(0,12)}.zip`);
    } catch { setCopied("묶음을 만들지 못했습니다. 이미지와 지시문을 개별로 저장하세요."); }
    finally { setPacking(false); }
  }
  return <details><summary>다른 AI에 시안 비교 요청하기</summary>
    <p>두 이미지를 저장한 뒤 Gemini 등 팀에서 사용하는 대화에 직접 첨부하고 지시문을 붙여 넣으세요.</p>
    <button type="button" className="btn" disabled={packing} onClick={()=>void downloadBundle()}>{packing ? "묶음 준비 중…" : "이미지 2장·지시문 ZIP 저장"}</button>
    {files.map(({label, image, name}) => <a key={label} className="btn"
      href={`data:${image.raster.mime};base64,${image.base64}`}
      download={name}>
      {label === "before" ? "수정 전 이미지 저장" : "수정 후 이미지 저장"}</a>)}
    <label><input type="checkbox" checked={includeReference} onChange={event => {
      setIncludeReference(event.target.checked); setCopied("");
    }} />에셋 대장 ID·두 시안 번호와 파일명·프로젝트 시안 참조를 검토 지시문에 포함</label>
    {(notes || feedback) && <label><input type="checkbox" checked={includeNotes} onChange={event => {
      setIncludeNotes(event.target.checked); setCopied("");
    }} />선택한 버전의 수정 메모를 검토 지시문에 포함</label>}
    {choices.length > 0 && <fieldset><legend>검토 지시문에 포함할 기준 시안 의견</legend>
      {choices.map(({event,key}) => <label key={key} className="block"><input type="checkbox" checked={selectedComments.includes(key)}
        onChange={e=>{const checked=e.target.checked; setSelectedComments(previous=>checked?[...previous,key]:previous.filter(value=>value!==key)); setCopied("");}} />
        {reviewSourceLabel(event.source)} · {event.notes}</label>)}</fieldset>}
    <label>검토 지시문<textarea ref={promptBox} className="onb-key" rows={5} readOnly value={instructions} onFocus={event => event.target.select()} /></label>
    <button type="button" className="btn" onClick={() => void copy()}>지시문 복사</button>
    <button type="button" className="btn" onClick={onAddReply}>받은 AI 답변을 이 버전의 의견으로 기록</button>
    {copied && <p role="status">{copied}</p>}
  </details>;
}

type CommentDraft = { author: string; notes: string; requestId: string };
type CommentSource = "team" | "ai";
type VersionCommentDrafts = Record<string, Partial<Record<CommentSource, CommentDraft>>>;

function commentDraftLabel(drafts?: VersionCommentDrafts[string]) {
  return [drafts?.team?.notes.trim() && "팀원", drafts?.ai?.notes.trim() && "외부 AI"].filter(Boolean).join("·");
}

function readCommentDrafts(key: string): VersionCommentDrafts {
  const drafts: VersionCommentDrafts = Object.create(null);
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || "{}");
    for (const [version, sources] of Object.entries(saved)) {
      if (!sources || typeof sources !== "object") continue;
      for (const source of ["team", "ai"] as const) {
        const draft = (sources as Partial<Record<CommentSource, CommentDraft>>)[source];
        if (draft && typeof draft.author === "string" && typeof draft.notes === "string" && typeof draft.requestId === "string") {
          (drafts[version] ??= {})[source] = draft;
        }
      }
    }
  } catch { /* 탭 저장소를 읽을 수 없으면 빈 초안에서 시작한다. */ }
  return drafts;
}
function RetouchComments({ record, image, before, feedback, parentComments, busy, run, save, showOnOpen, drafts, updateDraft }: {
  parentComments: AssetRecord["history"];
  drafts?: Partial<Record<CommentSource, CommentDraft>>;
  updateDraft: (source: CommentSource, draft: CommentDraft, savedRequest?: string) => void;
  before?: AssetImage; feedback?: string;
  record: AssetRecord; image: AssetImage; busy: boolean; showOnOpen: boolean;
  run: (operation: () => Promise<void>) => Promise<void>;
  save: (fields: object) => Promise<void>;
}) {
  const [source, setSource] = useState<CommentSource>(() => drafts?.ai?.notes.trim() && !drafts.team?.notes.trim() ? "ai" : "team");
  const { author, notes, requestId } = drafts?.[source] ?? { author: "", notes: "", requestId: "" };
  const edit = (fields: Partial<Pick<CommentDraft, "author" | "notes">>) => {
    updateDraft(source, { author, notes, ...fields, requestId: crypto.randomUUID() });
  };
  const submit = async () => {
    try {
      await save({ candidateId: image.id, source, author, notes, requestId });
    } catch (error) {
      if (error instanceof TypeError) throw new Error("저장 응답을 받지 못했습니다. 연결이 돌아오면 같은 의견을 다시 저장하세요.");
      throw error;
    }
    updateDraft(source, { author, notes: "", requestId: "" }, requestId);
  };
  const authorField = useRef<HTMLInputElement>(null);
  const comments = record.history.filter(event => ["source_comment", "retouch_comment"].includes(event.action) && event.candidateId === image.id);
  const container = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (showOnOpen && container.current) {
      container.current.open = true;
      container.current.scrollIntoView({ block: "center" });
    }
  }, [showOnOpen]);
  const draftLabel = commentDraftLabel(drafts);
  return <><details ref={container}><summary>이 버전의 검토 의견 ({comments.length}){draftLabel && ` · ${draftLabel} 초안 있음`}</summary>
    {commentList(comments)}
    <fieldset className="knowledge-form" disabled={busy}><legend>의견 남기기</legend>
      <label>의견 출처<select value={source} onChange={e => setSource(e.target.value === "ai" ? "ai" : "team")}>
        <option value="team">팀원{drafts?.team?.notes.trim() && " · 초안"}</option>
        <option value="ai">외부 AI{drafts?.ai?.notes.trim() && " · 초안"}</option></select></label>
      <label>{source === "ai" ? "도구·모델 이름" : "작성자 이름"}<input ref={authorField} value={author} maxLength={80} onChange={e => edit({ author: e.target.value })} /></label>
      <label>검토 의견<textarea value={notes} onChange={e => edit({ notes: e.target.value })} /></label>
      {notes.length > 1200 && <p role="status">의견은 1,200자까지 저장할 수 있습니다. 현재 {notes.length.toLocaleString("ko-KR")}자입니다.</p>}
      <button type="button" className="btn" disabled={!author.trim() || !notes.trim() || notes.length > 1200} onClick={() => void run(submit)}>의견 저장</button>
    </fieldset></details>
    {before && <ReviewHandoff record={record} before={before} after={image} feedback={feedback} comments={parentComments} onAddReply={() => {
      setSource("ai");
      if (container.current) container.current.open = true;
      authorField.current?.focus();
    }} />}</>;
}

export function AssetRecordReports({ project, record, busy, run }: {
  project: string; record: AssetRecord; busy: boolean; run: (operation: () => Promise<void>) => Promise<void>;
}) {
  const [savedReport, setSavedReport] = useState<{ revision: number; ts: number; vault: ReportVaultReceipt } | null>(null);
  const [reportHistory, setReportHistory] = useState<{ ts: number; revision: number; title: string }[] | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [historyError, setHistoryError] = useState(false);
  useEffect(() => {
    if (!historyOpen || busy) return;
    const request = new AbortController();
    setReportHistory(null);
    setHistoryError(false);
    const query = new URLSearchParams({ project, asset: record.id, includeMeasurements: "1" });
    void fetch("/api/reports?" + query, {cache:"no-store", signal:request.signal})
      .then(async response => {
        if (!response.ok) throw Error();
        const { reports } = await response.json();
        if (!request.signal.aborted) setReportHistory(reports);
      })
      .catch(() => { if (!request.signal.aborted) setHistoryError(true); });
    return () => request.abort();
  }, [historyOpen, busy, project, record.id, savedReport?.ts, refresh]);
  const [showReport, setShowReport] = useState(false);
  const [reportSnapshot, setReportSnapshot] = useState<AssetRecord | null>(null);
  async function latestReportRecord(): Promise<AssetRecord> {
    const query = new URLSearchParams({ project, id: record.id });
    const response = await fetch("/api/asset-pipeline?" + query, { cache: "no-store" });
    if (!response.ok) throw new Error("최신 에셋 기록을 불러오지 못했습니다.");
    const { record: latest } = await response.json();
    setReportSnapshot(latest);
    return latest;
  }
  const previewRecord = reportSnapshot && reportSnapshot.revision >= record.revision ? reportSnapshot : record;
  return <>
    <details onToggle={event => {
      setShowReport(event.currentTarget.open);
      if (event.currentTarget.open) void run(async () => { await latestReportRecord(); });
    }}>
      <summary>수정 이력 보고서 보기</summary>
      {showReport && <Markdown text={assetReviewReport(previewRecord, { includeProjectPaths: true })} />}
    </details>
    <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => {
      const latest = await latestReportRecord();
      downloadReport({ title: `에셋-수정-이력-${latest.id}-r${latest.revision}`, agent: "art", ts: latest.updatedAt,
        markdown: assetReviewReport(latest) });
    })}>{record.candidates.length ? "수정 이력 저장 (.md)" : "참고 이미지 사용권 보고서 저장 (.md)"}</button>
    {record.candidates.length > 0 && <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => {
      const latest = await latestReportRecord();
      downloadBlob(new Blob([assetVersionCsv(latest)], { type: "text/csv;charset=utf-8" }),
        `에셋-버전-${latest.id}-r${latest.revision}.csv`);
    })}>시안별 제작·사용권 표 저장 (.csv)</button>}
    <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => {
      const latest = await latestReportRecord();
      if (savedReport?.revision === latest.revision) return;
      const receipt = await saveReportWithReceipt(project, "art", `에셋 수정 이력 · ${latest.spec.title} · v${latest.revision}`, "", "report", { id: latest.id, revision: latest.revision });
      setSavedReport({ revision: latest.revision, ...receipt });

    })}>현재 수정 이력을 보고서함에 저장</button>
    {savedReport && <ArtReportReceipt project={project} receipt={savedReport} label={`v${savedReport.revision}`} busy={busy} run={run} />}
    <details onToggle={event => setHistoryOpen(event.currentTarget.open)}>
      <summary>이 에셋의 수정 이력·측정 보고서</summary>
      <button type="button" className="btn tiny" disabled={busy} onClick={() => setRefresh(n=>n+1)}>보고서 목록 새로고침</button>
      {!reportHistory && <p role="status">{historyError?"목록을 불러오지 못했습니다. 새로고침해 주세요.":busy?"작업이 끝나면 목록을 갱신합니다.":"보고서 목록을 불러오는 중입니다."}</p>}
      {reportHistory && (reportHistory.length ? <ul>{reportHistory.map(report => <li key={report.ts}>
        <button type="button" className="btn" disabled={busy} onClick={() => void run(() => openArtReport(project, report.ts))}>
          {report.title} · 대장 개정 {report.revision} · {new Date(report.ts).toLocaleString("ko-KR")} 열기
        </button>
      </li>)}</ul> : <p>이 에셋에 연결된 수정 이력·측정 보고서가 없습니다.</p>)}
    </details>
  </>;
}

export function AssetRetouchPanel({ project, record, busy, run, mutate, commentVersion, meshVersion, imageVersion, submittedVersion }: {
  submittedVersion?: string;
  commentVersion?: string; meshVersion?: string; imageVersion?: string;
  project: string;
  record: AssetRecord;
  busy: boolean;
  run: (operation: () => Promise<void>) => Promise<void>;
  mutate: (action: string, fields: object, keepDraft?: boolean) => Promise<void>;
}) {
  const draftKey = "ve-art-comment-drafts:" + JSON.stringify([project, record.id]);
  const [commentDrafts, setCommentDrafts] = useState(() => readCommentDrafts(draftKey));
  const [draftStorageError, setDraftStorageError] = useState(false);
  useEffect(() => {
    try {
      if (Object.values(commentDrafts).some(version => version.team?.requestId || version.ai?.requestId)) {
        sessionStorage.setItem(draftKey, JSON.stringify(commentDrafts));
      } else {
        sessionStorage.removeItem(draftKey);
      }
      setDraftStorageError(false);
    } catch { setDraftStorageError(true); }
  }, [draftKey, commentDrafts]);
  const retouches = record.candidates.filter(image => image.retouch);
  const label = (image: AssetImage) => candidateLabel(record, image.id);
  const previousApprovalId = pendingRestoreEvent(record)?.candidateId;
  const linkedVersion = meshVersion ?? commentVersion ?? imageVersion;
  const [selectedId, setSelectedId] = useState(() => {
    if (submittedVersion && retouches.some(image => image.id === submittedVersion)) return submittedVersion;
    if (linkedVersion) return retouches.find(image => image.id === linkedVersion)?.id ?? "";
    return retouches.find(image => image.id === previousApprovalId)?.id ?? retouches.at(-1)?.id ?? "";
  });
  const sourceLink = imageVersion ?? commentVersion;
  const [parentId, setParentId] = useState(() => sourceLink
    ? record.candidates.find(image => image.id === sourceLink)?.id ?? ""
    : record.approval?.candidateId ?? record.candidates[0]?.id ?? "");
  const comparisonSelect = useRef<HTMLSelectElement>(null);
  const parentSelect = useRef<HTMLSelectElement>(null);
  const [origin, setOrigin] = useState<keyof typeof origins>("unknown");
  const [artist, setArtist] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [chatAgent, setChatAgent] = useState("");
  const [chatImages, setChatImages] = useState<ChatFile[]>([]);
  const [imageId, setImageId] = useState("");
  const [imageStatus, setImageStatus] = useState("");
  const chatImage = chatImages.find(image => image.id === imageId);
  useEffect(() => {
    if (!chatAgent) return;
    const controller = new AbortController();
    async function loadImages() {
      const response = await fetch(chatFileEndpoint(project, chatAgent, { list: "1" }), { signal: controller.signal });
      if (!response.ok) throw new Error();
      const data = await response.json();
      const images = (data.files as ChatFile[]).filter(item => item.kind === "image");
      if (controller.signal.aborted) return;
      setChatImages(images);
      setImageStatus(data.incomplete ? "일부 첨부 기록을 읽을 수 없습니다." : images.length ? "" : "이 채팅에 저장된 이미지가 없습니다.");
    }
    void loadImages().catch(() => {
      if (!controller.signal.aborted) setImageStatus("채팅 첨부를 불러올 수 없습니다.");
    });
    return () => controller.abort();
  }, [project, chatAgent]);
  const [licenseStatus, setLicenseStatus] = useState<keyof typeof licenseLabels>("unknown");
  const [licenseNotes, setLicenseNotes] = useState("");
  const [notes, setNotes] = useState("");
  const [decisionAuthor, setDecisionAuthor] = useState("");
  const [baselineId, setBaselineId] = useState("");
  const [reviewed, setReviewed] = useState(false);
  useEffect(() => { setReviewed(false); }, [record.revision]);
  const [consent, setConsent] = useState(false);
  const [editableFile, setEditableFile] = useState<File | null>(null);
  const [sourceConsent, setSourceConsent] = useState(false);
  const selected = retouches.find(image => image.id === selectedId);
  const aiSource = selected && recordedAiSource(record, selected);
  const lineage = selected && traceAssetVersions(record, selected);
  const license = selected && assetLicense(record, selected);
  const blockedReason = selected && license ? approvalBlockReason(selected, license.status) : "";
  const parent = record.candidates.find(image => image.id === selected?.retouch?.parentId);
  const baseline = record.candidates.find(image => image.id === baselineId && image.id !== selectedId) ?? parent;
  const submissionParent = record.candidates.find(image => image.id === parentId);
  const submissionFeedback = rejectionAt(record.history, parentId);
  const submittedAt = selected ? record.history.findIndex(event => event.action === "image_added" && event.imageId === selected.id) : -1;
  const parentFeedback = parent && rejectionAt(record.history, parent.id, submittedAt);
  const parentComments = parent ? versionComments(record.history,parent.id,submittedAt) : [];
  const editableSource = record.editableSources?.find(source => source.candidateId === selectedId);
  const newestFirst = [...record.history].reverse();
  const boundary = newestFirst.findIndex(event => event.action === "restored_requires_review");
  const currentHistory = boundary < 0 ? newestFirst : newestFirst.slice(0, boundary);
  const meshDecisionFor = (candidateId: string) => {
    const source = record.editableSources?.find(file => file.candidateId === candidateId);
    const decision = currentHistory.find(event => event.action === "mesh_review" && event.candidateId === candidateId);
    return source && decision?.meshHash === source.sha256 ? decision : undefined;
  };
  const meshRequest = meshReworkRequests(record).get(selectedId);
  const selectedMeshDecision = meshDecisionFor(selectedId);
  const parentMeshDecision = meshDecisionFor(parentId);
  const latest = currentHistory.find(event => event.candidateId === selectedId && ["approved", "retouch_rejected"].includes(event.action));
  const reviewing = selected && !latest && selectedId !== record.approval?.candidateId;
  const prior = record.candidates.filter(image => image.id !== record.approval?.candidateId &&
    currentHistory.some(event => event.action === "approved" && event.candidateId === image.id));
  const items = requestLines(selected);
  const [checkedItems, setCheckedItems] = useState<boolean[]>([]);
  useEffect(() => {setCheckedItems([]); setReviewed(false);}, [record.revision,selectedId,baselineId,decisionAuthor]);
  const countChecked = items.filter((_,i) => checkedItems[i]).length;
  const approvalFields = { requestReview:items.length ? {sha:selected?.artRequest?.sha,candidateId:selectedId,items:checkedItems} : undefined, notes, confirmed: reviewed, styleReviewed: reviewed, acknowledgeLicense: reviewed };
  const submit = async () => {
    let selectedFile = file;
    if (chatAgent && chatImage) {
      const response = await fetch(chatFileEndpoint(project, chatAgent, { id: chatImage.id }));
      if (!response.ok) throw new Error("선택한 채팅 이미지의 원본을 확인할 수 없습니다.");
      selectedFile = new File([await response.blob()], chatImage.name, { type: chatImage.mime });
    }
    if (!selectedFile) return;
    if (selectedFile.size > 4 * 1024 * 1024) throw new Error("리터치 이미지 파일은 4 MiB 이하여야 합니다.");
    const encoded = await encodeUpload(selectedFile);
    const source = chatImage ? `채팅 첨부 · ${chatAgent} · ${chatImage.id} · ${chatImage.name}` : selectedFile.name;
    await mutate("add-retouch", { kind: "candidate", parentId, artist, origin, notes: description, consent, name: selectedFile.name, base64: encoded,
      provenance: { tool: "아티스트 로컬 제출", source, licenseStatus, licenseNotes } });
  };
  const attachSource = async () => {
    if (!editableFile) return;
    if (editableFile.size > 4 * 1024 * 1024) throw new Error("편집 원본은 4 MiB 이하여야 합니다.");
    await mutate("attach-source", { candidateId: selectedId, name: editableFile.name, base64: await encodeUpload(editableFile), consent: sourceConsent });
    setEditableFile(null);
    setSourceConsent(false);
  };
  const saveReview = async (action: string, fields: object) => {
    await mutate(action, fields);
    setNotes("");
    setReviewed(false);
  };
  useEffect(() => {
    if (submittedVersion && !decisionAuthor && !notes && !editableFile) selectComparison(submittedVersion);
  }, [submittedVersion]);
  function selectComparison(id: string, comparisonId = "") {
    setBaselineId(comparisonId);
    setReviewed(false);
    if (id === selectedId) return;
    setDecisionAuthor("");
    setSelectedId(id);
    setNotes("");
    setEditableFile(null);
    setSourceConsent(false);
  }
  const commentsFor = (image: AssetImage, before?: AssetImage) => (
    <RetouchComments showOnOpen={image.id === commentVersion} key={"comments-" + image.id} record={record} image={image} before={before} feedback={before ? parentFeedback : undefined} parentComments={before ? parentComments : []} busy={busy} run={run}
        drafts={commentDrafts[image.id]} updateDraft={(source, draft, savedRequest) => setCommentDrafts(previous => {
          const version = previous[image.id];
          if (savedRequest && version?.[source]?.requestId !== savedRequest) return previous;
          return { ...previous, [image.id]: { ...version, [source]: draft } };
        })}
        save={fields => mutate("retouch-comment", fields)} />
  );
  const sourceUrl = "/api/asset-pipeline?" + new URLSearchParams({ project, id: record.id, source: selectedId }).toString();
  return <section className="knowledge-form">
    <h3>에셋 대장 · 리터치</h3>
    <AssetRecordReports project={project} record={record} busy={busy} run={run} />
    <p className="dim">에셋 ID {record.id} · 기록 버전 {record.revision}</p>
    <fieldset className="knowledge-form" disabled={busy}>
      <legend>리터치본 제출 · {retouches.length}/{MAX_RETOUCHES}</legend>
      <p className="dim">원본·수정본·편집 파일을 포함한 에셋 기록 전체의 저장 한도는 32 MiB입니다.</p>
      <label>기준 시안<select className="knowledge-title" ref={parentSelect} value={parentId} onChange={event => { setParentId(event.target.value); setConsent(false); }}>
        {!parentId && <option value="">기준 시안을 선택하세요</option>}
        {record.candidates.map(image => <option value={image.id} key={image.id}>{label(image)}</option>)}
      </select></label>
      {submissionParent && <a className="btn" href={`data:${submissionParent.raster.mime};base64,${submissionParent.base64}`}
        download={submissionParent.name}>선택한 기준 시안 내려받기</a>}
      {submissionParent && <ArtistExchange key={record.project + record.id + parentId + record.revision} record={record}
        image={submissionParent} run={run} mutate={(action,fields) => mutate(action,fields,true)} full={retouches.length >= MAX_RETOUCHES} />}
      {parentMeshDecision?.decision === "rejected" && <p>기준 OBJ의 수정 요청 · {parentMeshDecision.author} · {parentMeshDecision.notes}</p>}
      {submissionFeedback && <p>기준 시안의 수정 요청 · {submissionFeedback}</p>}
      {submissionParent && !submissionParent.retouch && commentsFor(submissionParent)}
      {submissionParent?.retouch && <ParentComments key={parentId} comments={versionComments(record.history,parentId)} title="기준 시안에 남긴 검토 의견" />}
      <label>이번 수정의 제작 방식<select className="knowledge-title" value={origin} onChange={event => {
        setOrigin(event.target.value as keyof typeof origins); setConsent(false);
      }}>{Object.entries(origins).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>리터치 담당자<input className="onb-key" value={artist} maxLength={160} onChange={event => setArtist(event.target.value)} /></label>
      <label>수정 내용<textarea className="onb-key" value={description} maxLength={2000} onChange={event => setDescription(event.target.value)} /></label>
      <label>수정본 사용권<select className="knowledge-title" value={licenseStatus} onChange={event => setLicenseStatus(event.target.value as keyof typeof licenseLabels)}>
        {Object.entries(licenseLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select></label>
      <label>수정본 사용권 근거<textarea className="onb-key" value={licenseNotes} maxLength={2000} onChange={event => setLicenseNotes(event.target.value)} /></label>
      <label>리터치 파일 위치<select value={chatAgent} onChange={event => {
        setChatAgent(event.target.value); setFile(null); setImageId(""); setChatImages([]); setConsent(false); setImageStatus("첨부 확인 중…");
      }}><option value="">내 PC</option>{AGENTS.map(agent => <option key={agent.id} value={agent.id}>{agent.name} 채팅</option>)}</select></label>
      {chatAgent ? <>
        <label>채팅에서 가져올 이미지<select value={imageId} onChange={event => { setImageId(event.target.value); setConsent(false); }}>
          <option value="">이미지 선택</option>{chatImages.map(image => <option key={image.id} value={image.id}>{image.name} · {image.width}×{image.height} · {image.id.slice(0, 8)}</option>)}
        </select></label>
        {imageStatus && <p role="status">{imageStatus}</p>}
        {chatImage && <img width={144} alt={chatImage.name} src={chatFileEndpoint(project, chatAgent, { id: chatImage.id, preview: "1" })} />}
      </> : <label>리터치 PNG·JPEG<input className="onb-key" type="file" accept=".png,.jpg,.jpeg" onChange={event => { setConsent(false); setFile(event.target.files?.[0] ?? null); }} /></label>}
      <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />사람이 수정한 파일을 이 프로젝트에 보관합니다.</label>
      <button className="btn" disabled={!parentId || !artist.trim() || !description.trim() || !(file || chatImage) || !consent || retouches.length >= MAX_RETOUCHES}
        onClick={() => void run(submit)}>리터치본 저장</button>
      {retouches.length >= MAX_RETOUCHES && <p>이 에셋의 리터치 버전 보관 한도에 도달했습니다.</p>}
    </fieldset>
    {linkedVersion && !selected && !record.candidates.some(image => image.id === sourceLink && !image.retouch) && <p role="status">링크된 리터치본을 이 에셋에서 찾을 수 없습니다.{retouches.length > 0 && " 비교할 버전을 선택하세요."}</p>}
    {retouches.length > 0 && <label>비교할 리터치본<select className="knowledge-title" ref={comparisonSelect} value={selectedId} onChange={event => selectComparison(event.target.value)}>
        {!selected && <option value="">버전 선택</option>}
        {retouches.map(image => {
          const draftLabel = commentDraftLabel(commentDrafts[image.id]);
          return <option value={image.id} key={image.id}>{label(image)}{image.id === previousApprovalId && " · 복원 전 마지막 승인본"}{draftLabel && ` · ${draftLabel} 초안`}</option>;
        })}
      </select></label>}
    {lineage && <details key={selectedId + "-lineage"}>
      <summary>제작 경로와 버전별 사용권 ({lineage.versions.length})</summary>
      {!lineage.complete && <p>기준 버전 연결이 끊겼거나 중복되어 원본까지 확인할 수 없습니다.</p>}
      <ol>{lineage.versions.map(version => <li key={version.id}>
        <strong>{label(version)}</strong> · {origins[version.origin ?? "unknown"]} · {licenseLabels[fileLicenseStatus(version.provenance.licenseStatus)]}
        <div>출처 {version.provenance.source || "미기록"} · 도구 {version.provenance.tool || "미기록"}</div>
        <div>사용권 근거 · {version.provenance.licenseNotes || "미기록"}</div>
        {version.retouch && <div>수정 · {version.retouch.artist} · {version.retouch.notes}</div>}
      </li>)}</ol>
    </details>}
    {selected && parent && baseline && <>
      <ParentComments key={selected.id} comments={parentComments} title="이 수정본 제출 전에 기준 시안에 남긴 의견" />
      <VersionComparison key={"comparison-" + selected.id} record={record} parent={parent} selected={selected} baseline={baseline} onBaseline={id => { setBaselineId(id); setReviewed(false); }} busy={busy} run={run} />
      {draftStorageError && <p role="status">이 탭에 의견 초안을 보관할 수 없습니다. 새로고침 전에 의견을 저장하세요.</p>}
      {commentsFor(selected, parent)}
      <LocalArtReview key={record.id + selected.id} project={project} record={record} image={selected} saving={busy}
        save={fields => void run(() => mutate("retouch-comment", fields))} />
      {meshRequest && <p>제출 당시 기준 OBJ의 수정 요청 · {meshRequest.author} · {meshRequest.notes}</p>}
      {parentFeedback && <p>제출 당시 기준 시안의 수정 요청 · {parentFeedback}</p>}
      <p>원본부터 이번 버전까지의 AI 사용 기록 · {aiSource ? aiSource.name + " · " + origins[aiSource.origin!] : "확인된 기록 없음"}</p>
      {license && <p>기준 버전 포함 사용권 · {licenseLabels[license.status]}{license.source && license.source.id !== selected.id && <> · 기준 파일 {license.source.name} · {license.source.provenance.licenseNotes || "근거 미입력"}</>}</p>}
      {selected.artRequest && <details open>
        <summary>이 버전의 수정 요청</summary>
        <p className="whitespace-pre-wrap break-words">{selected.artRequest.brief || "요청문 없음"}</p>
        <small className="break-all">요청 파일 SHA-256 · {selected.artRequest.sha}</small>
      </details>}
      <p>{selected.retouch?.artist} · {selected.retouch?.notes}</p>
      <LocalPsdReview key={selectedId+"/"+baseline.id} raster={selected.raster} attached={editableSource}
        reference={baseline.id!==selectedId?record.editableSources?.find(s=>s.candidateId===baseline.id):undefined}/>
      {editableSource?.name.toLowerCase().endsWith(".psd") && <PsdReview raster={selected.raster} key={selectedId} after={editableSource}
        before={baseline.id!==selectedId?record.editableSources?.find(source=>source.candidateId===baseline.id):undefined}/>}
      {editableSource?.name.toLowerCase().endsWith(".obj") && <MeshReview key={"view-" + selectedId}
        record={record}
        after={editableSource} before={record.editableSources?.find(source => source.candidateId === baseline.id && source.name.toLowerCase().endsWith(".obj"))} />}
      {editableSource?.name.toLowerCase().endsWith(".obj") && <MeshDecision focus={meshVersion === selectedId}
        key={`${selectedId}/${editableSource.sha256}/${selectedMeshDecision ? record.history.indexOf(selectedMeshDecision) : -1}`} source={editableSource} busy={busy}
        last={selectedMeshDecision}
        save={fields => void run(() => mutate("review-mesh", fields))} />}
      {editableSource ? <EditableSourceDownload key={selectedId} source={editableSource} url={sourceUrl} /> : <fieldset key={selectedId} className="knowledge-form" disabled={busy}>
        <legend>선택한 리터치의 편집 원본</legend>
        <label>편집 원본 PSD·OBJ · 최대 4 MiB<input className="onb-key" type="file" accept=".psd,.obj" onChange={event => {
          setEditableFile(event.target.files?.[0] ?? null);
          setSourceConsent(false);
        }} /></label>
        {editableFile?.name.toLowerCase().endsWith(".obj") && <p>메시 파일 한 개를 보관합니다. 재질과 텍스처는 별도 파일입니다.</p>}
        <label><input type="checkbox" checked={sourceConsent} onChange={event => setSourceConsent(event.target.checked)} />이 편집 원본을 프로젝트 백업에 포함합니다.</label>
        <button className="btn" disabled={!editableFile || !sourceConsent} onClick={() => void run(attachSource)}>편집 원본 연결</button>
      </fieldset>}
      {selected.id === record.approval?.candidateId && <p>현재 승인 버전</p>}
      {(latest?.action === "retouch_rejected" || selectedMeshDecision?.decision === "rejected") && <div>
        {latest?.action === "retouch_rejected" && <p>반려 · {latest.notes}</p>}
        <button type="button" className="btn" disabled={busy || retouches.length >= MAX_RETOUCHES} onClick={() => {
          setParentId(selected.id); setConsent(false); parentSelect.current?.focus();
        }}>이 버전을 기준으로 수정본 제출</button>
      </div>}
    </>}
    {reviewing && <fieldset className="knowledge-form" disabled={busy}>
      <legend>버전 검토 · {label(selected)}</legend>
      {baseline && <p>화면 비교 기준 · {label(baseline)}</p>}
      {blockedReason && <p>채택 보류 · {blockedReason}</p>}
      <label>검토자 이름 {items.length ? "(채택 시 필수)" : "(선택)"}<input value={decisionAuthor} maxLength={80} onChange={event => { setDecisionAuthor(event.target.value); setReviewed(false); }} /></label>
      {items.length > 0 && <fieldset>
        <legend>요청 반영 확인 · {countChecked}/{items.length}</legend>
        <p>이름을 먼저 적고 화면에서 확인한 줄만 체크하세요. 누락이 있으면 이유를 적어 반려하세요.</p>
        {items.map((line,i) => <p key={i}><label className="break-words">
          <input type="checkbox" checked={!!checkedItems[i]} disabled={!decisionAuthor.trim()} onChange={e => {
            const next = [...checkedItems]; next[i] = e.target.checked;
            setCheckedItems(next); setReviewed(false);
          }}/> {i+1}. {line}
        </label></p>)}
      </fieldset>}
      <label>채택·반려 이유<textarea className="onb-key" value={notes} maxLength={2000} onChange={event => { setNotes(event.target.value); setReviewed(false); }} /></label>
      <label><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} />선택 버전의 화면·용도·규격·사용권을 직접 확인했습니다.</label>
      {reviewing && <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <button className="btn primary" disabled={!!blockedReason || !reviewed || !notes.trim() || countChecked !== items.length || (!!items.length && !decisionAuthor.trim())} onClick={() => void run(() => saveReview("approve", { ...approvalFields, author: decisionAuthor.trim() || undefined, candidateId: selectedId, comparisonBaselineId: baseline?.id }))}>리터치본 채택</button>
        <button className="btn" disabled={!notes.trim()} onClick={() => void run(() => saveReview("reject-retouch", { notes, author: decisionAuthor.trim() || undefined, candidateId: selectedId, comparisonBaselineId: baseline?.id }))}>리터치본 반려</button>
      </div>}
    </fieldset>}
    {prior.length > 0 && <RestoreApproval key={record.id} record={record} busy={busy} candidates={prior}
      current={record.candidates.find(image => image.id === record.approval?.candidateId)}
      restore={(candidateId, reason, author) => run(() => mutate("restore-version", {
        candidateId, notes: reason, author, confirmed: true, styleReviewed: true, acknowledgeLicense: true,
      }))} />}
    {record.history.some(event => ["approved", "retouch_rejected"].includes(event.action)) && <details>
      <summary>채택·반려·복원 이력</summary>
      <ul>{record.history.flatMap((event, index) => {
        if (!["approved", "retouch_rejected"].includes(event.action)) return [];
        const name = event.candidateId ? candidateLabel(record, event.candidateId) : "시안 미기록";
        const retouch = retouches.find(image => image.id === event.candidateId);
        const previousId = approvalBeforeRestore(record, index);
        const before = previousId ? record.candidates.find(image => image.id === previousId) : undefined;
        const after = event.restored && record.candidates.find(image => image.id === event.candidateId);
        return <li key={index}>{new Date(event.at).toLocaleString("ko-KR")} · {name} · {event.restored ? "복원" : event.action === "approved" ? "채택" : "반려"} · {event.notes || "당시 이벤트에 미기록"}
          {(retouch || event.requestReview) && <p>{requestReviewLabel(retouch,event)}</p>}
          {event.author && <p>결정 검토자 · {event.author}</p>}
          {event.comparisonBaselineId && <p>화면 비교 기준 · {candidateLabel(record, event.comparisonBaselineId)}</p>}
          {after && <RestoreComparison before={before} after={after} record={record} />}
          {retouch && record.candidates.some(image => image.id === retouch.retouch?.parentId) && <>{" "}<button type="button" className="btn" aria-label={name + " 수정 전후 비교"} onClick={() => {
            selectComparison(retouch.id, event.comparisonBaselineId);
            comparisonSelect.current?.focus();
          }}>수정 전후 비교</button></>}
        </li>;
      })}</ul>
    </details>}
  </section>;
}
