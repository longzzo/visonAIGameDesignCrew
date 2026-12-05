import { useEffect, useRef, useState } from "react";
import { PLAYTEST_FEEDBACK_CATEGORIES, PLAYTEST_MAX_BYTES, summarizeBuildPacing, eventNames, timecode, playtestEventLocation, playtestEventDescription, playtestChoiceName,
  type PlaytestFeedback, type PlaytestFeedbackCategory, type PlaytestReport, type PlaytestSummary } from "../../shared/playtest-report";
import { PlaytestCohortPanel } from "./PlaytestCohortPanel";

function elapsed(ms: number | null) {
  if (ms === null) return "기록 없음";
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

async function request<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const response = await fetch(endpoint, options);
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || "플레이테스트 기록을 읽지 못했습니다.");
  return data as T;
}

function PlaytestSessionFeedback({ endpoint, report }: { endpoint: string; report: PlaytestReport }) {
  const url = endpoint + "&feedback=1&id=" + report.sessionId;
  const [feedback, setFeedback] = useState<PlaytestFeedback[]>([]);
  const [observer, setObserver] = useState("");
  const [category, setCategory] = useState<PlaytestFeedbackCategory>("combat");
  const [eventIndex, setEventIndex] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const pending = useRef<{ id: string; content: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void request<{ feedback: PlaytestFeedback[] }>(url, { signal: controller.signal })
      .then(data => { setFeedback(data.feedback); setReady(true); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [url]);

  async function save() {
    setBusy(true);
    setError("");
    setSaved(false);
    const draft = { observer: observer.trim(), category, eventIndex, note: note.trim() };
    const content = JSON.stringify(draft);
    if (pending.current?.content !== content) pending.current = { content, id: crypto.randomUUID() };
    try {
      const data = await request<{ feedback: PlaytestFeedback[] }>(url, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...draft, id: pending.current.id }),
      });
      setFeedback(data.feedback);
      setNote("");
      setSaved(true);
      pending.current = null;
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <details className="orch-card card-output">
    <summary>팀 의견 {feedback.length}건</summary>
    {feedback.length > 0 && <ul>{feedback.map(item => {
      const event = item.eventIndex === null ? null : report.events[item.eventIndex];
      return <li key={item.id}>
        <strong>{PLAYTEST_FEEDBACK_CATEGORIES[item.category]} · {item.observer}</strong>
        {event && <div>{playtestEventDescription(event)}</div>}
        <div>{item.note}</div>
      </li>;
    })}</ul>}
    <form className="knowledge-form" onSubmit={event => { event.preventDefault(); if (ready && !busy && observer.trim() && note.trim()) void save(); }}>
      <label>기록자 별칭 <input className="model-select" aria-label="기록자 별칭" maxLength={48} value={observer} required disabled={busy} onChange={event => setObserver(event.target.value)} /></label>
      <label>의견 분류 <select className="model-select" aria-label="의견 분류" value={category} disabled={busy} onChange={event => setCategory(event.target.value as PlaytestFeedbackCategory)}>
        {Object.entries(PLAYTEST_FEEDBACK_CATEGORIES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>연결할 이벤트 <select className="model-select" aria-label="연결할 이벤트" disabled={busy} value={eventIndex ?? ""}
        onChange={event => setEventIndex(event.target.value === "" ? null : Number(event.target.value))}>
        <option value="">세션 전체</option>
        {report.events.map((event, index) => <option key={index} value={index}>{playtestEventDescription(event)}</option>)}
      </select></label>
      <label>관찰 내용 <textarea className="model-select" aria-label="관찰 내용" maxLength={1200} value={note} required disabled={busy} onChange={event => setNote(event.target.value)} /></label>
      <button className="btn small" disabled={busy || !ready || !observer.trim() || !note.trim()}>팀 의견 저장</button>
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">팀 의견을 저장했습니다.</p>}
    </form>
  </details>;
}

export function PlaytestReports({ project }: { project: string }) {
  const endpoint = "/api/playtests?" + new URLSearchParams({ project });
  const [sessions, setSessions] = useState<PlaytestSummary[]>([]);
  const [unreadable, setUnreadable] = useState(0);
  const [build, setBuild] = useState("");
  const [selected, setSelected] = useState("");
  const [report, setReport] = useState<PlaytestReport | null>(null);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load(signal?: AbortSignal) {
    const data = await request<{ sessions: PlaytestSummary[]; unreadable: number }>(endpoint, { signal });
    setSessions(data.sessions);
    setUnreadable(data.unreadable);
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch((failure: Error) => {
      if (!controller.signal.aborted) setError(failure.message);
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [endpoint]);

  useEffect(() => {
    setReport(null);
    if (!selected) return;
    const controller = new AbortController();
    void request<{ report: PlaytestReport }>(endpoint + "&id=" + selected, { signal: controller.signal })
      .then(data => setReport(data.report))
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [endpoint, selected]);

  async function importFile(file: File) {
    setError(""); setMessage("");
    if (file.size > PLAYTEST_MAX_BYTES) { setError("기록 파일은 256 KiB까지 가져올 수 있습니다."); return; }
    setBusy(true);
    try {
      const result = await request<{ report: PlaytestReport; duplicate: boolean }>(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: await file.text(),
      });
      setBuild(result.report.buildGuid);
      setSelected(result.report.sessionId);
      setMessage(result.duplicate ? "이미 보관된 기록을 열었습니다." : "현재 프로젝트에 기록을 저장했습니다.");
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  const builds = [...new Set(sessions.map(session => session.buildGuid))];
  const currentBuild = build || builds[0];
  const filtered = sessions.filter(session => session.buildGuid === currentBuild);
  const player = filtered.filter(session => session.capture === "player" && !session.truncated && !session.cohortTest);
  const selectedIsTest = filtered.find(session => session.sessionId === selected)?.cohortTest;
  const defeats = player.filter(session => session.defeats > 0);
  const pacing = summarizeBuildPacing(filtered, currentBuild);
  return <div className="doc-split">
    <div className="doc-list">
      <section className="knowledge-form">
        <label>플레이테스트 JSON 가져오기
          <input aria-label="플레이테스트 JSON 가져오기" type="file" accept=".json,application/json" disabled={busy}
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void importFile(file);
            }} />
        </label>
        {builds.length > 0 && <label>빌드 선택
          <select aria-label="빌드 선택" value={build || builds[0]} onChange={event => { setBuild(event.target.value); setSelected(""); }}>
            {builds.map(guid => <option key={guid} value={guid}>{guid}</option>)}
          </select>
        </label>}
      </section>
      {filtered.map(session => <button className={`doc-list-item ${selected === session.sessionId ? "active" : ""}`}
        key={session.sessionId} onClick={() => setSelected(session.sessionId)}>
        <span className="doc-item-title">{session.cohortTest ? "기능 시험 기록" : session.capture === "automated" ? "자동 검증" : "직접 플레이 기록"} · {session.sessionId.slice(0, 8)}</span>
        <span className="dim">{elapsed(session.durationMs)}{session.lastRoute && " · " + playtestChoiceName(session.lastRoute)}</span>
      </button>)}
    </div>
    <div className="doc-body">
      <div className="doc-readable">
        <h2>《잔불지기》 플레이테스트</h2>
        <p>게임에서 <b>Tab → 새 플레이테스트 시작</b>을 선택하고, 종료할 때 저장한 JSON 파일을 가져오세요.</p>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        {unreadable > 0 && <p>읽을 수 없는 저장 기록 {unreadable}건이 있습니다.</p>}
        {filtered.length > 0 && <p>직접 플레이 {player.length}건 · 2분 이내 첫 불씨 {player.filter(item => item.firstEmberMs !== null && item.firstEmberMs <= 120_000).length}건
          {" · "}패배 후 재시작 {defeats.filter(item => item.retriesAfterDefeat > 0).length}/{defeats.length}건
          {player.some(item => item.ventHits > 0) && ` · 배기 피해 ${player.reduce((total, item) => total + item.ventHits, 0)}회`}
          {" · "}귀환 {player.filter(item => item.firstReturnMs !== null).length}건</p>}
        {currentBuild && <section aria-label="팀 플레이 페이싱">
          <h3>첫 귀환 시간</h3>
          <p>{pacing.returned > 0
            ? `8분 미만 ${pacing.under}건 · 8~12분 ${pacing.target}건 · 12분 초과 ${pacing.over}건 · 중앙값 ${elapsed(pacing.median)}`
            : "집계할 직접 플레이 귀환 기록이 없습니다."}
          {pacing.unfinished > 0 && ` · 귀환 기록 없음 ${pacing.unfinished}건`}</p>
          <a className="btn small" href={endpoint + "&download=team&build=" + currentBuild}>팀 검토 보고서 내려받기</a>
        </section>}
        {currentBuild && <PlaytestCohortPanel key={currentBuild} endpoint={endpoint} build={currentBuild} sessions={filtered}
          onChanged={() => void load().catch(failure => setError(failure.message))} />}
        {report && <>
          <h3>{selectedIsTest ? "기능 시험 기록" : report.capture === "automated" ? "자동 검증 기록" : "직접 플레이에서 내보낸 기록"}</h3>
          <p>빌드 <code>{report.buildGuid}</code> · 게임 활성 시간 {elapsed(report.durationMs)} · {report.endedBy === "quit" ? "게임 종료 시 저장" : "내보내기로 저장"}</p>
          {report.truncated && <p>긴 세션의 일부 이벤트만 저장되었습니다.</p>}
          <p><a className="btn small" href={endpoint + "&id=" + report.sessionId + "&download=1"}>기록 JSON 내려받기</a></p>
          <table cellPadding={6}>
            <thead><tr><th scope="col">시간</th><th scope="col">이벤트</th><th scope="col">장소·선택</th></tr></thead>
            <tbody>{report.events.map((event, index) => <tr key={index}>
              <td><code>{timecode(event.atMs)}</code></td>
              <td>{eventNames[event.kind]}{event.afterDefeat && " · 패배 후"}</td>
              <td>{playtestEventLocation(event) || "—"}</td>
            </tr>)}</tbody>
          </table>
          {report.capture === "player" && !selectedIsTest && <PlaytestSessionFeedback key={report.sessionId} endpoint={endpoint} report={report} />}
        </>}
      </div>
    </div>
  </div>;
}
