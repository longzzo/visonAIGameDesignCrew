import { useEffect, useState } from "react";
import { CUE_GPU_DELTA_MS, CUE_MIN_MS, CUE_NAMES, CUE_TIMING_MAX_BYTES, type CueTimingSummary } from "../../shared/cue-timing";

const ms = (value: number | null) => value === null ? "미측정" : `${value.toFixed(2)} ms`;

export function CueTimingPanel({ url }: { url: string }) {
  const [opened, setOpened] = useState(false);
  const [reports, setReports] = useState<CueTimingSummary[]>([]);
  const [active, setActive] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!opened) return;
    const request = new AbortController();
    setBusy(true);
    setError("");
    void fetch(url + "&timing=list", { signal: request.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "전투 계측 목록을 읽지 못했습니다.");
      if (!request.signal.aborted) setReports(data.reports);
    }).catch(reason => { if (!request.signal.aborted) setError(reason.message); })
      .finally(() => { if (!request.signal.aborted) setBusy(false); });
    return () => request.abort();
  }, [opened, url]);

  const upload = async (file: File) => {
    setError("");
    setNotice("");
    if (file.size > CUE_TIMING_MAX_BYTES) { setError("계측 JSON 파일 크기를 확인하세요."); return; }
    setBusy(true);
    try {
      const response = await fetch(url + "&timing=import", { method: "POST", headers: { "Content-Type": "application/json" }, body: file });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "전투 계측을 가져오지 못했습니다.");
      const report: CueTimingSummary = data.report;
      setReports(rows => [report, ...rows.filter(entry => entry.id !== report.id)]);
      setActive(report.id);
      setNotice(data.duplicate ? "이 프로젝트에 이미 저장한 계측입니다." : "전투 계측을 저장했습니다.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "전투 계측을 가져오지 못했습니다."); }
    finally { setBusy(false); }
  };
  const report = reports.find(entry => entry.id === active) ?? reports[0];

  return <details className="orch-card card-output" onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
    <summary>전투 예고·GPU 계측 결과</summary>
    {opened && <>
      <p>Unity Windows Player의 계측 JSON을 가져오면 예고부터 피해까지의 시간과 GPU p95를 표본에서 계산합니다.</p>
      <label>계측 JSON <input aria-label="전투 계측 JSON" type="file" accept=".json,application/json" disabled={busy}
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void upload(file); }} /></label>
      {error && <p role="alert" className="mcp-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {report && <div className="doc-readable md">
        <label>계측 보고서 <select aria-label="전투 계측 보고서" className="model-select" value={report.id} disabled={busy} onChange={event => setActive(event.target.value)}>
          {reports.map(item => <option key={item.id} value={item.id}>{item.buildGuid.slice(0, 12)} · {item.graphics} · {item.id.slice(0, 8)}</option>)}
        </select></label>
        <p>가져온 계측 · Unity {report.unity} · {report.graphics} · {report.graphicsApi} · {report.width}×{report.height}</p>
        <p>보고서의 빌드 GUID <code className="deliver-path">{report.buildGuid}</code></p>
        <table><caption>오프스크린 게임 카메라의 첫 예고부터 피해까지</caption>
          <thead><tr><th>예고</th><th>표시</th><th>틱</th><th>시간</th><th>600 ms 기준</th></tr></thead>
          <tbody>{report.cues.map(cue => <tr key={`${cue.kind}-${cue.highContrast}`}>
            <td>{CUE_NAMES[cue.kind]}</td><td>{cue.highContrast ? "고대비" : "표준"}</td><td>{cue.ticks}</td>
            <td>{ms(cue.elapsedMs)}</td><td>{cue.elapsedMs >= CUE_MIN_MS ? "충족" : "미달"}</td>
          </tr>)}</tbody>
        </table>
        <table><caption>고정 카메라 압력파 윤곽 부하</caption>
          <thead><tr><th>구간</th><th>추가 윤곽</th><th>GPU 표본</th><th>CPU p95</th><th>GPU p95</th></tr></thead>
          <tbody>{report.windows.map((window, index) => <tr key={index}>
            <td>{index + 1}</td><td>{window.rings}</td><td>{window.gpuSamples}</td><td>{ms(window.cpuP95)}</td><td>{ms(window.gpuP95)}</td>
          </tr>)}</tbody>
        </table>
        <p>GPU p95 증가 최대 {ms(report.gpuWorstDelta)} · {report.gpuWorstDelta === null ? "판정 보류" : report.gpuWorstDelta <= CUE_GPU_DELTA_MS ? "2 ms 기준 충족" : "2 ms 기준 미달"}</p>
        <p>예열 {report.warmupFrames}프레임 · 수집 {report.collectionFrames}프레임 · 대상 카메라 {report.renderedScene}</p>
        <a className="btn small" href={`${url}&timing=${report.id}`} download>전투 계측 Markdown 내려받기</a>
        <a className="btn small" href={`${url}&timing=${report.id}&download=json`} download>원본 계측 JSON 내려받기</a>
      </div>}
    </>}
  </details>;
}
