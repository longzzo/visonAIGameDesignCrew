import { useEffect, useRef, useState } from "react";
import { downloadBlob } from "../lib/reports";
import type { BuildJobStatus, BuildJobView, BuildResult, BuildWorkerView } from "../../shared/build-workers";

const statusName: Record<BuildJobStatus, string> = {
  queued: "대기", leased: "입력 준비", running: "실행 중", uncertain: "연결 유실 · 결과 대기",
  canceling: "취소 요청 중", succeeded: "빌드 완료", failed: "실패", canceled: "취소",
};
const eventName: Record<BuildJobView["history"][number]["event"], string> = {
  queued: "빌드 요청", claimed: "작업 PC 수락", started: "Unity 실행 준비 완료", packageReceived: "빌드 파일 전송 및 해시 확인", cancelRequested: "취소 요청",
  succeeded: "산출물 확인", failed: "실패 보고", canceled: "취소 기록",
};
const reasons: Record<BuildResult["reason"], string> = {
  completed: "Windows 빌드 산출물 확인", "source-changed": "승인한 프로젝트의 지문 변경",
  "snapshot-failed": "격리 작업 복사본 준비 실패", "editor-failed": "Unity 실행 실패",
  "invalid-artifact": "빌드 GUID 또는 실행 파일 확인 실패", canceled: "작업 중지",
  "transfer-failed": "Windows 빌드 파일을 가져오지 못함",
  "lease-lost": "연결 유실로 빌드 종료", interrupted: "이전 실행 중단으로 종료 증거 없음",
};
const terminal = (status: BuildJobStatus) => status === "succeeded" || status === "failed" || status === "canceled";
type Dashboard = { workers: BuildWorkerView[]; jobs: BuildJobView[] };
type Enrollment = { workerId: string; token: string };

function WorkerSetup({ workerId }: { workerId: string }) {
  const [server, setServer] = useState(window.location.origin);
  const [source, setSource] = useState("");
  const [unity, setUnity] = useState("");
  const [workRoot, setWorkRoot] = useState("");
  const [inspection, setInspection] = useState("");
  const [notice, setNotice] = useState("");
  function download() {
    try {
      const url = new URL(server);
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
    } catch { setNotice("같은 PC의 루프백 주소 또는 원격 HTTPS 서버 주소를 입력하세요."); return; }
    let result;
    try { result = JSON.parse(inspection); } catch { /* 아래에서 형식 오류를 표시한다. */ }
    if (!/^\d{4}\.\d+\.\d+[abfp]\d+$/.test(result?.unity ?? "") || !/^[a-f0-9]{64}$/.test(result?.sourceSha256 ?? "")) {
      setNotice("inspect 명령이 출력한 Unity 버전과 소스 해시를 포함한 JSON을 붙여넣으세요."); return;
    }
    const settings = { server, workerId, source: source.trim(), unity: unity.trim(), workRoot: workRoot.trim(), unityVersion: result.unity, sourceSha256: result.sourceSha256 };
    downloadBlob(new Blob([JSON.stringify(settings, null, 2)], { type: "application/json" }), "worker-settings.json");
    setNotice("worker-settings.json을 다운로드했습니다.");
  }
  return <details><summary>이 PC의 연결 설정 만들기</summary>
    <p>작업 PC에서 PowerShell을 열고 <code>node --version</code>을 확인하세요. Node.js가 필요하며, 실제 빌드에는 프로젝트 버전에 맞는 Unity Editor와 Windows 빌드 모듈이 필요합니다.</p>
    <p>내려받은 도구가 있는 폴더에서 아래 명령의 경로를 격리한 프로젝트 폴더로 바꾸어 실행하세요.</p>
    <pre>node .\windows-build-worker.mjs inspect "D:\UnityTestLab\EmberkeeperFirstRoom"</pre>
    <label>검사 결과 JSON<textarea value={inspection} onChange={e => setInspection(e.target.value)} /></label>
    <label>Vision Engine 서버 주소<input value={server} onChange={e => setServer(e.target.value)} /></label>
    <p>작업 PC가 다른 컴퓨터라면 그 PC에서 접근할 수 있는 Vision Engine HTTPS 주소를 입력하세요.</p>
    <label>검사한 프로젝트 폴더<input value={source} onChange={e => setSource(e.target.value)} /></label>
    <label>Unity.exe 전체 경로<input value={unity} onChange={e => setUnity(e.target.value)} /></label>
    <label>원본과 분리된 작업 폴더<input value={workRoot} onChange={e => setWorkRoot(e.target.value)} /></label>
    <button type="button" className="btn small" disabled={![source, unity, workRoot, inspection, server].every(v => v.trim())} onClick={download}>작업 PC 설정 다운로드</button>
    {notice && <p role="status">{notice}</p>}
    <p>설정 파일을 도구 옆에 놓고 같은 PowerShell에서 아래 두 줄을 실행하세요. 첫 줄에서 등록 키를 입력합니다.</p>
    <pre>{'$env:VE_BUILD_WORKER_TOKEN = [System.Net.NetworkCredential]::new("", (Read-Host "등록 키" -AsSecureString)).Password\nnode .\\windows-build-worker.mjs run .\\worker-settings.json'}</pre>
  </details>;
}

export function BuildWorkerPanel({ project }: { project: string }) {
  const endpoint = "/api/build-workers?" + new URLSearchParams({ project });
  const [dashboard, setDashboard] = useState<Dashboard>({ workers: [], jobs: [] });
  const [name, setName] = useState("");
  const [registration, setRegistration] = useState<Enrollment | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitted = useRef(new Map<string, string>());

  async function load(signal?: AbortSignal) {
    const response = await fetch(endpoint, { signal: signal ?? AbortSignal.timeout(4500) });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "작업 PC 기록을 읽지 못했습니다.");
    setDashboard(data);
  }
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      try { await load(controller.signal); }
      catch (failure) { if (!controller.signal.aborted) setError((failure as Error).message); }
      finally { if (!controller.signal.aborted) timer = window.setTimeout(() => void refresh(), 2500); }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [endpoint]);

  async function act(input: Record<string, string>) {
    setBusy(true);
    setError("");
    let workerRequest: string | undefined;
    try {
      if (input.action === "submit") {
        workerRequest = input.workerId;
        const requestId = submitted.current.get(workerRequest) ?? crypto.randomUUID();
        submitted.current.set(workerRequest, requestId);
        input = { ...input, requestId };
      }
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(5000), body: JSON.stringify(input) });
      const payload = await response.json();
      if (!response.ok || !payload.ok) throw new Error(payload.error || "작업 PC 요청에 실패했습니다.");
      if (workerRequest) submitted.current.delete(workerRequest);
      if (input.action === "enroll") {
        setRegistration({ workerId: payload.workerId, token: payload.token });
        setName("");
      }
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="knowledge-form" aria-label="Windows 작업 PC">
    <h3>Windows 작업 PC</h3>
    <p>등록한 PC가 연결되면 승인한 《잔불지기》 Unity 소스로 Windows 빌드를 요청할 수 있습니다.</p>
    <p><a className="btn small" href={endpoint + "&tool=win-worker"}>작업 PC 도구 다운로드</a></p>
    {error && <p role="alert">{error}</p>}
    <form onSubmit={event => { event.preventDefault(); if (name.trim()) void act({ action: "enroll", name }); }}>
      <label>작업 PC 이름 <input aria-label="작업 PC 이름" value={name} maxLength={60} onChange={event => setName(event.target.value)} /></label>
      <button type="submit" className="btn small" disabled={busy || !name.trim()}>작업 PC 등록</button>
    </form>
    {registration && <div>
      <p>작업 PC 설정에 ID를 넣고 등록 키를 <code>VE_BUILD_WORKER_TOKEN</code> 환경 변수로 전달하세요. 이 화면에서 한 번 표시합니다.</p>
      <label>작업 PC ID <input aria-label="작업 PC ID" readOnly value={registration.workerId} /></label>
      <label>등록 키 <input aria-label="등록 키" readOnly value={registration.token} spellCheck={false} /></label>
      <button className="btn small" type="button" onClick={() => setRegistration(null)}>등록 키 닫기</button>
    </div>}
    {dashboard.workers.map(worker => <div className="mcp-server" key={worker.id}>
      <p><b>{worker.name}</b> · {worker.enabled ? worker.online ? "연결됨" : "연결 대기" : "등록 철회"}</p>
      {worker.enabled && <WorkerSetup workerId={worker.id} />}
      {worker.target && <p>Unity {worker.target.unity} · <code title={worker.target.sourceSha256}>{worker.target.sourceSha256.slice(0, 12)}</code></p>}
      <button className="btn small" disabled={busy || !worker.online || !worker.target}
        onClick={() => void act({ action: "submit", workerId: worker.id })}>Windows 빌드 요청</button>
      {worker.enabled && <button className="btn small" disabled={busy}
        onClick={() => void act({ action: "revoke", workerId: worker.id })}>등록 철회</button>}
    </div>)}
    {dashboard.jobs.length > 0 && <h4>빌드 작업 기록</h4>}
    {dashboard.jobs.map(job => <details key={job.id}>
      <summary>{statusName[job.status]} · {job.id.slice(0, 8)}</summary>
      <p>Unity {job.target.unity} · 소스 <code>{job.target.sourceSha256}</code></p>
      <ol>
        {job.history.map((line, index) => <li key={index}>
          {new Date(line.at).toLocaleTimeString("ko-KR")} · {eventName[line.event]}
        </li>)}
      </ol>
      {job.result && <div>
        <p>{reasons[job.result.reason]}{job.result.exitCode !== null && " · 종료 코드 " + job.result.exitCode}</p>
        {job.result.reason === "editor-failed" && <p>작업 PC의 작업 폴더(workRoot)에서 <code className="deliver-path">{job.id}/editor.log</code>를 확인하세요. 파일이 있는데도 경로를 찾지 못하면 짧은 작업 폴더에서 다시 빌드하세요. 로그가 없으면 Unity 실행 경로와 권한을 확인하세요.</p>}
        {job.result.buildGuid && <p>빌드 GUID <code>{job.result.buildGuid}</code></p>}
        {job.result.artifactSha256 && <p>실행 파일 SHA-256 <code>{job.result.artifactSha256}</code></p>}
        {job.result.playerDataSha256 && <p>게임 데이터 SHA-256 <code>{job.result.playerDataSha256}</code></p>}
      </div>}
      {job.bundle && <div>
        <a className="btn small" href={endpoint + "&download=" + encodeURIComponent(job.id)}>Windows 빌드 ZIP 다운로드</a>
        <p>{job.bundle.fileCount}개 파일 · {(job.bundle.bytes / 1024 / 1024).toFixed(1)} MiB</p>
        <p>ZIP SHA-256 <code>{job.bundle.sha256}</code></p>
      </div>}
      {!terminal(job.status) && job.status !== "canceling" && <button className="btn small" disabled={busy}
        onClick={() => void act({ action: "cancel", jobId: job.id })}>빌드 취소</button>}
    </details>)}
  </section>;
}
