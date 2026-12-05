import { useEffect, useState } from "react";
import { currentSteamSales, firstSteamSaleSummary, STEAM_OPERATIONS_SOURCES, STEAM_SALES_REPORT_MAX_BYTES,
  type SteamOperations, type SteamSalesSlice } from "../../shared/steam-operations";
import type { SteamCandidateView } from "../../shared/steam-release";
import { SteamSupportPanel } from "./SteamSupportPanel";

const publicationFields = [
  ["steamBuildId", "Steam BuildID"], ["packageId", "유료 PackageID"], ["partnerId", "PartnerID"],
] as const;

export function SteamOperationsPanel({ endpoint, project, candidate, candidates }: {
  endpoint: string; project: string; candidate: SteamCandidateView; candidates: SteamCandidateView[];
}) {
  const url = endpoint + "&operations=" + candidate.id;
  const [operations, setOperations] = useState<SteamOperations | null>(null);
  const [ready, setReady] = useState(false);
  const [writable, setWritable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [publication, setPublication] = useState({ mode: "", steamBuildId: "", packageId: "", partnerId: "", releasedAt: "", confirmed: false });
  const [reviewer, setReviewer] = useState("");
  const [reference, setReference] = useState("");
  const [date, setDate] = useState("");
  const [sources, setSources] = useState<File[]>([]);
  const [preview, setPreview] = useState<(SteamSalesSlice & { previewSha256: string; previous?: SteamSalesSlice }) | null>(null);
  const [statement, setStatement] = useState({ month: "", status: "reported", amountUsd: "" });

  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "판매·정산 기록을 읽지 못했습니다.");
      setOperations(data.operations);
      setWritable(data.writable);
      setReady(true);
    }).catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [url]);

  async function act(action: string, values: Record<string, unknown> = {}) {
    setBusy(true);
    if (action === "sales-preview") setPreview(null);
    setError("");
    setSaved("");
    try {
      if (action === "sales-preview" || action === "sales-record") {
        if (!sources.length || sources.reduce((size,file)=>size+file.size,0) > STEAM_SALES_REPORT_MAX_BYTES) throw new Error("합계 1 MiB 이하의 GetDetailedSales JSON을 선택하세요.");
        const pages = await Promise.all(sources.map(async file => new TextDecoder("utf-8", { fatal:true, ignoreBOM:true }).decode(await file.arrayBuffer())));
        values = { ...values, report: pages.length === 1 ? pages[0] : pages, date };
      }
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, revision: candidate.revision, reviewer, reference, ...values }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "판매·정산 기록을 저장하지 못했습니다.");
      if (action === "sales-preview") setPreview(data.preview);
      else {
        setOperations(data.operations);
        setWritable(data.writable);
        setReference("");
        setSaved("기록을 저장했습니다.");
        if (action === "sales-record") { setSources([]); setPreview(null); }
      }
    } catch (failure) {
      if (action === "sales-record") setPreview(null);
      setError((failure as Error).message);
    }
    finally { setBusy(false); }
  }

  const sales = currentSteamSales(operations?.sales ?? []);
  const published = operations?.publication;
  const canPublish = ready && candidate.localApprovalCurrent && !published;
  const hasReference = Boolean(reviewer.trim() && reference.trim());
  return <details className="orch-card card-output">
    <summary>공개·판매·정산{published?.mode === "test" ? " · 시험 기록" : published ? " · 담당자 공개 기록" : ""}</summary>
    <p><a className="btn small" href={STEAM_OPERATIONS_SOURCES.reporting} target="_blank" rel="noreferrer">Steamworks 판매·정산 안내</a></p>
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">{saved}</p>}
    {!published && <p>{canPublish ? "Steamworks에서 확인한 실제 공개 정보와 배포 근거를 기록하세요." : "해당 빌드의 팀 내부 승인을 먼저 기록하세요."}</p>}
    {published && <>
      <p>공개 {published.releasedAt.replace("T", " ")} KST · Steam BuildID {published.steamBuildId} · 유료 PackageID {published.packageId}</p>
      <p>{firstSteamSaleSummary(published, sales, writable)}</p>
      <a className="btn small" href={url + "&download=1"}>판매·정산 보고서 내려받기</a>
    </>}
    {(canPublish || published && writable) && <div className="knowledge-form">
      <label>기록 담당자 <input className="model-select" aria-label="기록 담당자" maxLength={64} value={reviewer} disabled={busy} onChange={event => setReviewer(event.target.value)} /></label>
      <label>확인 근거 위치 <input className="model-select" aria-label="확인 근거 위치" maxLength={240} placeholder="문서 ID 또는 내부 보관 위치" value={reference} disabled={busy} onChange={event => setReference(event.target.value)} /></label>
    </div>}
    {canPublish && <form className="knowledge-form" onSubmit={event => { event.preventDefault(); void act("publication-record", publication); }}>
      <label>기록 유형 <select className="model-select" aria-label="기록 유형" required value={publication.mode} disabled={busy}
        onChange={event => setPublication(previous => ({ ...previous, mode: event.target.value }))}>
        <option value="">선택</option><option value="store">Steam 실제 공개</option><option value="test">내부 시험</option>
      </select></label>
      {publicationFields.map(([key, label]) => <label key={key}>{label}
        <input className="model-select" aria-label={label} inputMode="numeric" maxLength={10} required disabled={busy} value={publication[key]}
          onChange={event => setPublication(previous => ({ ...previous, [key]: event.target.value }))} />
      </label>)}
      <label>공개 시각 KST <input className="model-select" aria-label="공개 시각 KST" type="datetime-local" required disabled={busy}
        value={publication.releasedAt} onChange={event => setPublication(previous => ({ ...previous, releasedAt: event.target.value }))} /></label>
      <label><input type="checkbox" checked={publication.confirmed} disabled={busy} onChange={event => setPublication(previous => ({ ...previous, confirmed: event.target.checked }))} />
        공개된 AppID·유료 패키지·기본 배포 빌드를 대조했습니다.</label>
      <button className="btn small" disabled={busy || !hasReference || !publication.confirmed}>공개 확인 기록</button>
    </form>}
    {published && <>
      <h3>파일별 판매·환불</h3>
      <p>수량과 매출은 등록한 파일에서 해당 패키지와 보고 일자(PT)에 일치한 행의 합계입니다. Steam이 여러 페이지로 응답하면 Steamworks에서 마지막 페이지까지 받았는지 확인한 뒤 파일을 함께 등록하세요. 같은 날짜에 새 파일을 등록하면 최신 파일의 집계를 사용합니다.</p>
      <p><a className="btn small" href={STEAM_OPERATIONS_SOURCES.detailedSales} target="_blank" rel="noreferrer">GetDetailedSales 형식</a>
        {" "}<a className="btn small" href={STEAM_OPERATIONS_SOURCES.refunds} target="_blank" rel="noreferrer">환불 자료 안내</a></p>
      {sales.length > 0 && <ul>{sales.map(entry => <li key={entry.date}>
        {entry.date} PT · 유료 판매 {entry.paidUnits} · 환불 {entry.returnedUnits} · 총매출 USD {entry.grossSalesUsd}
      </li>)}</ul>}
      {writable && <div className="knowledge-form">
        <label>보고 일자 PT <input className="model-select" aria-label="보고 일자 PT" type="date" value={date} disabled={busy}
          onChange={event => { setDate(event.target.value); setPreview(null); }} /></label>
        <label>Steam 판매 JSON · 같은 날짜의 페이지 여러 개 선택 가능<input aria-label="Steam 판매 JSON" type="file" multiple accept="application/json,.json" disabled={busy}
          onChange={event => { setSources(Array.from(event.target.files ?? [])); setPreview(null); event.currentTarget.value = ""; }} /></label>
        {sources.map((file,index)=><div key={index}>{file.name}</div>)}
        <button className="btn small" disabled={busy || !date || !sources.length} onClick={() => void act("sales-preview")}>판매 자료 미리보기</button>
        {preview && <>
          {preview.previous && <p>기존 기록 · 유료 판매 {preview.previous.paidUnits} · 환불 {preview.previous.returnedUnits} · 총매출 USD {preview.previous.grossSalesUsd}</p>}
          <p>{preview.date} PT · {preview.matchedRows}행 대조 · 유료 판매 {preview.paidUnits} · 환불 {preview.returnedUnits} · 총매출 USD {preview.grossSalesUsd}</p>
          <p>{preview.sourceFileCount ? `파일 ${preview.sourceFileCount}개 묶음` : "원본 파일"} SHA-256 · <code>{preview.sourceSha256}</code></p>
          <button className="btn small" disabled={busy || !hasReference}
            onClick={() => void act("sales-record", { previewSha256: preview.previewSha256, confirmed: true })}>대조한 판매 자료 기록</button>
        </>}
      </div>}
      <h3>월별 정산과 입금</h3>
      {operations.statements.length > 0 && <ul>{operations.statements.map((entry, index) => <li key={index}>
        {entry.month} · {entry.status === "received" ? "입금 확인" : "정산 보고 확인"} · USD {entry.amountUsd}
      </li>)}</ul>}
      {writable && <form className="knowledge-form" onSubmit={event => { event.preventDefault(); void act("statement-record", { ...statement, confirmed: true }); }}>
        <label>판매 월 PT <input className="model-select" aria-label="판매 월 PT" type="month" value={statement.month} disabled={busy} required
          onChange={event => setStatement(previous => ({ ...previous, month: event.target.value }))} /></label>
        <label>정산 상태 <select className="model-select" aria-label="정산 상태" value={statement.status} disabled={busy}
          onChange={event => setStatement(previous => ({ ...previous, status: event.target.value }))}>
          <option value="reported">정산 보고 확인</option><option value="received">입금 확인</option>
        </select></label>
        <label>보고 또는 실수령 금액 USD <input className="model-select" aria-label="정산 금액 USD" inputMode="decimal" value={statement.amountUsd}
          disabled={busy} required onChange={event => setStatement(previous => ({ ...previous, amountUsd: event.target.value }))} /></label>
        <button className="btn small" disabled={busy || !hasReference}>확인한 정산 기록</button>
      </form>}
      <SteamSupportPanel url={url} project={project} baseline={candidate} candidates={candidates} />
    </>}
  </details>;
}
