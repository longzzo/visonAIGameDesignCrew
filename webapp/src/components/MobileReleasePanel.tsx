import { useEffect, useState } from "react";
import { EMPTY_MOBILE_SCOPE, MOBILE_STAGE_LABELS, MOBILE_STORES, type MobileCandidateView, type MobileCheck,
  type MobileMilestone, type MobileScope, type MobileStore } from "../../shared/mobile-release";

const states: Record<MobileCheck["state"], string> = { pending: "확인 대기", blocked: "보류", review: "재검토", pass: "팀 확인", na: "범위 제외" };
const progress: Record<string, MobileMilestone["stage"][]> = {
  "": ["internal"], returned: ["internal"], internal: ["submitted"], submitted: ["returned", "approved"], approved: [],
};
const answers = [["unknown", "확인 전"], ["yes", "사용"], ["no", "미사용"]] as const;

function MobileRuleReview({ check, busy, onRecord }: { check: MobileCheck; busy: boolean; onRecord: (result: "pass" | "hold", note: string) => void }) {
  const [note, setNote] = useState("");
  return <details className="orch-card card-output" open={check.state === "blocked" || undefined}>
    <summary>{check.label} · {states[check.state]}</summary>
    <p>{check.guidance}</p>
    {check.reason && <p>{check.reason}</p>}
    {check.url && <p><a className="btn small" href={check.url} target="_blank" rel="noreferrer">공식 출처</a>{" "}
      확인 {check.checkedOn}{check.effective && " · 시행 " + check.effective}</p>}
    {check.last && <p>이전 기록 · {check.last.reviewer} · {check.last.evidence}</p>}
    {check.state !== "na" && <div className="knowledge-form">
      <label>확인 근거<textarea className="model-select" aria-label={check.label + " 확인 근거"} maxLength={1200} value={note}
        onChange={event => setNote(event.target.value)} /></label>
      <div className="knowledge-actions">
        <button className="btn small" disabled={busy || !note.trim() || Boolean(check.state === "blocked" && check.reason)} onClick={() => onRecord("pass", note)}>팀 확인 기록</button>
        <button className="btn small" disabled={busy || !note.trim()} onClick={() => onRecord("hold", note)}>보류 기록</button>
      </div>
    </div>}
  </details>;
}

export function MobileReleasePanel({ project, store }: { project: string; store: MobileStore }) {
  const url = "/api/mobile-release?" + new URLSearchParams({ project });
  const [all, setAll] = useState<MobileCandidateView[]>([]);
  const [id, setId] = useState("");
  const [mode, setMode] = useState("");
  const [scope, setScope] = useState(EMPTY_MOBILE_SCOPE);
  const [reviewer, setReviewer] = useState("");
  const [milestone, setMilestone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [refresh, setRefresh] = useState(0);
  const candidates = all.filter(candidate => candidate.store === store);
  const current = candidates.find(candidate => candidate.id === id);
  const scopeDirty = Boolean(current && JSON.stringify(current.scope) !== JSON.stringify(scope));

  function select(candidate: MobileCandidateView) {
    setId(candidate.id); setScope(candidate.scope); setError(""); setStatus(""); setMilestone("");
  }
  useEffect(() => {
    const signal = new AbortController();
    void fetch(url, { signal: signal.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "모바일 출시 후보를 읽지 못했습니다.");
      const rows = data.candidates as MobileCandidateView[];
      setAll(rows);
      const initial = rows.find(candidate => candidate.store === store);
      if (initial) select(initial);
    }).catch((problem: Error) => { if (!signal.signal.aborted) setError(problem.message); });
    return () => signal.abort();
  }, [url, store, refresh]);

  async function save(action: string, fields: Record<string, unknown>) {
    setBusy(true); setError(""); setStatus("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id, revision: current?.revision, reviewer, ...fields }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "모바일 검토 기록을 저장하지 못했습니다.");
      const candidate = data.candidate as MobileCandidateView;
      setAll(previous => action === "create" ? [candidate, ...previous] : previous.map(row => row.id === candidate.id ? candidate : row));
      if (action === "create") { select(candidate); setMode(""); }
      if (action === "scope") setScope(candidate.scope);
      if (action === "milestone") setMilestone("");
      setStatus("기록을 저장했습니다.");
    } catch (problem) { setError((problem as Error).message); }
    finally { setBusy(false); }
  }
  const update = <K extends keyof MobileScope>(key: K, value: MobileScope[K]) => setScope(previous => ({ ...previous, [key]: value }));
  const textField = (key: "appId" | "buildLabel" | "artifactSha256" | "regions" | "submissionDate", label: string, maxLength?: number) =>
    <label>{label} <input className="model-select" aria-label={label} type={key === "submissionDate" ? "date" : "text"}
      disabled={busy} value={scope[key]} maxLength={maxLength} onChange={event => update(key, event.target.value)} /></label>;
  const numberField = (key: "androidApi" | "closedTesters" | "closedDays" | "xcode" | "iosSdk" | "iosDeployment", label: string) =>
    <label>{label} <input className="model-select" aria-label={label} type="number" min={0} step={1} disabled={busy} value={scope[key] || ""}
      onChange={event => update(key, Number(event.target.value))} /></label>;
  const optionField = <K extends "account" | "runtimeAi" | "aiPersonalData" | "externalBeta" | "billing">(key: K, label: string, values: readonly (readonly [string, string])[]) =>
    <label>{label} <select className="model-select" aria-label={label} disabled={busy} value={scope[key]} onChange={event => update(key, event.target.value as MobileScope[K])}>
      {values.map(([value, caption]) => <option value={value} key={value}>{caption}</option>)}
    </select></label>;
  const organization = [["unknown", "확인 전"], ["organization", "조직 계정"]] as const;

  return <div className="doc-split">
    <div className="doc-list">
      <section className="knowledge-form">
        <label>후보 유형 <select className="model-select" aria-label="모바일 후보 유형" value={mode} onChange={event => setMode(event.target.value)}>
          <option value="">유형 선택</option><option value="team">팀 제출 준비</option><option value="test">기능 시험</option>
        </select></label>
        <button className="btn small" disabled={busy || !mode} onClick={() => void save("create", { store, mode })}>모바일 후보 추가</button>
      </section>
      {candidates.map(candidate => <button className={`doc-list-item ${candidate.id === id ? "active" : ""}`} key={candidate.id} disabled={busy}
        onClick={() => select(candidate)}>
        <span className="doc-item-title">{candidate.scope.buildLabel || "새 모바일 후보"}</span>
        <span className="dim">{candidate.mode === "test" && "시험 · "}개정 {candidate.revision}</span>
      </button>)}
    </div>
    <div className="doc-body"><div className="doc-readable">
      <h2>{MOBILE_STORES[store]} 출시 보좌</h2>
      {error && <p role="alert">{error}{" "}<button className="btn small" onClick={() => setRefresh(value => value + 1)}>후보 다시 읽기</button></p>}
      {status && <p role="status">{status}</p>}
      {!current && <p>팀 제출 준비 또는 기능 시험 유형을 골라 후보를 추가하세요.</p>}
      {current && <>
        <p>{current.mode === "test" ? "기능 시험" : "팀 제출 준비"} · {current.currentStage ? MOBILE_STAGE_LABELS[current.currentStage] : "근거 확인 대기"} · 개정 {current.revision}</p>
        <ReleaseReport key={current.id + "/" + current.revision} url={url + "&download=" + current.id} label="모바일 검토 보고서" />
        <details className="orch-card card-output" open>
          <summary>앱·제출 빌드 범위</summary>
          <form className="knowledge-form" onSubmit={event => { event.preventDefault(); void save("scope", { scope }); }}>
            {textField("appId", store === "play" ? "Android 패키지명" : "iOS 번들 ID", 120)}
            {textField("buildLabel", "모바일 빌드 라벨", 160)}
            {textField("artifactSha256", "담당자가 대조한 파일 SHA-256", 64)}
            {textField("regions", "모바일 판매 지역", 128)}
            {textField("submissionDate", "제출 예정일")}
            {optionField("account", "모바일 계정", store === "play" ? [...organization, ["new-personal", "2023-11-13 이후 개인"], ["existing-personal", "기존 개인"]]
              : [...organization, ["personal", "개인 계정"]])}
            {store === "play" ? <>
              {numberField("androidApi", "Android 대상 API")}
              {scope.account === "new-personal" && <>{numberField("closedTesters", "연속 참여 인원")}{numberField("closedDays", "연속 참여 일수")}</>}
            </> : <>{numberField("xcode", "Xcode 주 버전")}{numberField("iosSdk", "iOS SDK 주 버전")}{numberField("iosDeployment", "배포 대상 iOS 주 버전")}
              {optionField("externalBeta", "TestFlight 외부 베타", answers)}</>}
            {optionField("runtimeAi", "게임 실행 중 생성 AI", answers)}
            {optionField("aiPersonalData", "제삼자 AI에 개인정보 전달", answers)}
            {optionField("billing", "디지털 상품 결제", [["unknown", "확인 전"], ["none", "앱 내 디지털 결제 없음"], ["store", "기본 스토어 결제"], ["regional", "지역별 대체 결제·링크 검토"]])}
            <button className="btn small" disabled={busy}>모바일 범위 저장</button>
          </form>
        </details>
        {scopeDirty && <p>범위 변경을 저장한 뒤 검토를 기록하세요.</p>}
        <label>검토자 <input className="model-select" aria-label="모바일 검토자" maxLength={64} value={reviewer} onChange={event => setReviewer(event.target.value)} /></label>
        {current.checks.map(check => <MobileRuleReview key={current.id + check.id} check={check} busy={busy || scopeDirty || !reviewer.trim()}
          onRecord={(result, evidence) => void save("review", { rule: check.id, result, evidence })} />)}
        <section className="knowledge-form">
          <h3>스토어 진행 기록</h3>
          {current.milestones.length > 0 && <details>
            <summary>이전 확인 이력</summary>
            <ul>{current.milestones.map((item, index) => <li key={index}>
              {MOBILE_STAGE_LABELS[item.stage]} · {item.reviewer} · {item.evidence}
              {item.scope && <div>{item.scope.buildLabel} · {item.scope.regions} · {item.scope.submissionDate}</div>}
            </li>)}</ul>
          </details>}
          {current.ready && progress[current.currentStage ?? ""].length > 0 && <>
            <label>진행 근거<textarea className="model-select" aria-label="모바일 진행 근거" maxLength={1200} value={milestone} onChange={event => setMilestone(event.target.value)} /></label>
            <div className="knowledge-actions">{progress[current.currentStage ?? ""].map(stage => <button key={stage} className="btn small" disabled={busy || scopeDirty || !reviewer.trim() || !milestone.trim()}
              onClick={() => void save("milestone", { stage, evidence: milestone })}>{MOBILE_STAGE_LABELS[stage]} 기록</button>)}</div>
          </>}
        </section>
      </>}
    </div></div>
  </div>;
}
import { ReleaseReport } from "./ReleaseReport";
