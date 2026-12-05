import { useEffect, useState } from "react";
import { cohortResults, firstReturnLabel, PLAYTEST_COHORT_SIZE, type PlaytestCohort, type PlaytestCohortMode, type RetryObservation } from "../../shared/playtest-cohort";
import type { PlaytestSummary } from "../../shared/playtest-report";

const observationLabels: Record<RetryObservation, string> = {
  voluntary: "자발적으로 재도전", no_voluntary: "자발 재도전 없음", unobserved: "미관찰",
};
const draft = { code: "", sessionId: "", observer: "", note: "", retry: "unobserved" as RetryObservation, firstTime: false, consent: false };

function CohortRecords({ endpoint, build, mode, sessions, onChanged }: {
  endpoint: string; build: string; mode: PlaytestCohortMode; sessions: PlaytestSummary[]; onChanged: () => void;
}) {
  const url = `${endpoint}&trial=${mode}&build=${build}`;
  const [cohort, setCohort] = useState<PlaytestCohort>();
  const [input, setInput] = useState(draft);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "외부 플레이 관찰을 읽지 못했습니다.");
      setCohort(data.cohort);
    }).catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [url, reload]);

  async function save() {
    setError("");
    setSaved("");
    setBusy(true);
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, action: editing ? "amend" : "add", revision: cohort?.revision }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "참가자 관찰을 저장하지 못했습니다.");
      setCohort(data.cohort);
      setInput(previous => ({ ...draft, observer: previous.observer }));
      setEditing(false);
      setSaved("참가자 관찰을 저장했습니다.");
      onChanged();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  const collected = cohort?.participants ?? [];
  const results = cohort && cohortResults(cohort);
  const choices = sessions.filter(session => session.capture === "player" && !session.truncated
    && (mode === "test" || !session.cohortTest) && !collected.some(row => row.sessionId === session.sessionId));
  return <>
    {error && <p role="alert">{error}{" "}<button className="btn small" onClick={() => { setError(""); setReload(previous => previous + 1); }}>기록 다시 읽기</button></p>}
    {saved && <p role="status">{saved}</p>}
    {results && <>
      <p>참가 {results.collected}/{PLAYTEST_COHORT_SIZE}명</p>
      <ul>
        <li>2분 이내 첫 불씨 · {results.emberSuccess}명 (목표 4명) · 미관찰 {results.emberUnknown}명 · {results.emberStatus}</li>
        <li>패배 후 자발 재도전 · {results.retrySuccess}명 (목표 3명) · 미관찰 {results.retryUnknown}명 · {results.retryStatus}</li>
        <li>{firstReturnLabel(results.pacing)}</li>
      </ul>
      {collected.length > 0 && <p><a className="btn small" href={url + "&download=1"}>외부 플레이 관찰 보고서 내려받기</a></p>}
      {collected.length > 0 && <table cellPadding={6}>
        <thead><tr><th scope="col">참가 코드</th><th scope="col">첫 불씨</th><th scope="col">재도전 관찰</th><th scope="col">기록</th></tr></thead>
        <tbody>{collected.map(row => {
          const last = row.observations.at(-1)!;
          return <tr key={row.code}>
            <th scope="row">{row.code}</th>
            <td>{row.firstEmberMs === null ? "기록 없음" : (row.firstEmberMs / 1000).toFixed(3) + "초"}</td>
            <td>{observationLabels[last.retry]}</td>
            <td><a className="btn small" href={endpoint + "&download=1&id=" + row.sessionId}>세션 {row.sessionId.slice(0, 8)}</a>{" "}
              <button className="btn small" disabled={busy} onClick={() => {
                setEditing(true); setInput({ ...draft, code: row.code, sessionId: row.sessionId, observer: last.observer, retry: last.retry, note: last.note });
              }}>관찰 정정</button></td>
          </tr>;
        })}</tbody>
      </table>}
    </>}
    {cohort && !editing && collected.length < PLAYTEST_COHORT_SIZE && choices.length === 0 && <p>이 빌드의 직접 플레이 JSON을 가져오면 참가자 관찰을 연결할 수 있습니다.</p>}
    {cohort && (editing || collected.length < PLAYTEST_COHORT_SIZE && choices.length > 0) && <form className="knowledge-form" onSubmit={event => {
      event.preventDefault(); void save();
    }}>
      {editing ? <p>{input.code} 관찰 정정</p> : <>
        <label>참가 코드 <input className="model-select" aria-label="참가 코드" placeholder="예 P-042" value={input.code} required maxLength={16}
          onChange={event => setInput(previous => ({ ...previous, code: event.target.value }))} /></label>
        <label>참가자 세션 <select className="model-select" aria-label="참가자 세션" value={input.sessionId} required
          onChange={event => setInput(previous => ({ ...previous, sessionId: event.target.value }))}>
          <option value="">직접 플레이 세션 선택</option>
          {choices.map(session => <option value={session.sessionId} key={session.sessionId}>{session.sessionId.slice(0, 8)}</option>)}
        </select></label>
        <label><input type="checkbox" checked={input.firstTime} required onChange={event => setInput(previous => ({ ...previous, firstTime: event.target.checked }))} /> 처음 플레이한 참가자</label>
        <label><input type="checkbox" checked={input.consent} required onChange={event => setInput(previous => ({ ...previous, consent: event.target.checked }))} /> 참가자가 기록 사용에 동의함</label>
      </>}
      <label>관찰자 별칭 <input className="model-select" aria-label="관찰자 별칭" required value={input.observer} maxLength={48}
        onChange={event => setInput(previous => ({ ...previous, observer: event.target.value }))} /></label>
      <label>재도전 관찰 <select className="model-select" aria-label="재도전 관찰" value={input.retry}
        onChange={event => setInput(previous => ({ ...previous, retry: event.target.value as RetryObservation }))}>
        {Object.entries(observationLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>참가자 관찰 <textarea className="model-select" aria-label="참가자 관찰" required value={input.note} maxLength={800}
        onChange={event => setInput(previous => ({ ...previous, note: event.target.value }))} /></label>
      <button className="btn small" disabled={busy}>{editing ? "정정 저장" : "참가자 관찰 저장"}</button>
      {editing && <button className="btn small" type="button" disabled={busy} onClick={() => { setEditing(false); setInput(draft); }}>정정 취소</button>}
    </form>}
  </>;
}

export function PlaytestCohortPanel(props: { endpoint: string; build: string; sessions: PlaytestSummary[]; onChanged: () => void }) {
  const [mode, setMode] = useState<PlaytestCohortMode>("outside");
  return <details className="orch-card card-output">
    <summary>외부 플레이 관찰</summary>
    <label>관찰 기록 유형 <select className="model-select" aria-label="관찰 기록 유형" value={mode}
      onChange={event => setMode(event.target.value as PlaytestCohortMode)}>
      <option value="outside">외부 참가자</option><option value="test">기능 시험</option>
    </select></label>
    <CohortRecords {...props} mode={mode} key={mode} />
  </details>;
}
