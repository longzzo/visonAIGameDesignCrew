import { useEffect, useState } from "react";
import type { SteamCandidateView } from "../../shared/steam-release";
import { STEAM_ISSUE_CATEGORIES, steamIssueStatus, type SteamSupportLog } from "../../shared/steam-support";

const emptyIssue = { title: "", owner: "", category: "gameplay", reproduction: "", sessionId: "" };
const emptyCheck = { kind: "fix", candidateId: "", outcome: "fail", sessionId: "", reviewer: "", observation: "" };

export function SteamSupportPanel({ url, project, baseline, candidates }: {
  url: string; project: string; baseline: SteamCandidateView; candidates: SteamCandidateView[];
}) {
  const [data, setData] = useState<{ support: SteamSupportLog | null; writable: boolean }>();
  const [issueInput, setIssueInput] = useState(emptyIssue);
  const [check, setCheck] = useState(emptyCheck);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const endpoint = url + "&support=1";

  useEffect(() => {
    const controller = new AbortController();
    void fetch(endpoint, { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "지원 기록을 읽지 못했습니다.");
      setData(data);
    }).catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [endpoint]);

  async function save(action: string, fields: Record<string, unknown>) {
    setBusy(true);
    setSaved("");
    setError("");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...fields }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "지원 기록을 저장하지 못했습니다.");
      setData(data);
      if (action === "issue-add") {
        setIssueInput(emptyIssue);
        setSelected(data.support.issues.at(-1)?.id ?? "");
        setCheck(emptyCheck);
      } else setCheck(previous => ({ ...previous, observation: "", sessionId: "" }));
      setSaved("지원 기록을 저장했습니다.");
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  const issues = data?.support?.issues ?? [];
  const issue = issues.find(item => item.id === selected) ?? issues.at(-1);
  const others = candidates.filter(item => item.id !== baseline.id && item.scope.appId === data?.support?.appId && item.buildLinked);
  const proofBuild = check.kind === "rollback" ? baseline : others.find(item => item.id === check.candidateId);
  const used = new Set([issue?.incidentSessionId, ...(issue?.checks.map(item => item.sessionId) ?? [])]);
  const sessions = proofBuild?.playtests.filter(item => !item.truncated && !used.has(item.sessionId) && (check.outcome === "fail" || item.capture === "player")) ?? [];
  const readyToRollback = issue?.checks.filter(item => item.kind === "fix").at(-1)?.outcome === "pass";
  const sessionLink = (id: string) => "/api/playtests?" + new URLSearchParams({ project, id, download: "1" });
  const canCheck = proofBuild && (check.kind === "rollback" || check.outcome === "fail" || proofBuild.localApprovalCurrent)
    && sessions.some(item => item.sessionId === check.sessionId);

  return <details className="orch-card card-output">
    <summary>지원 이슈·패치·원복{data?.support?.mode === "test" ? " · 시험 기록" : ""}</summary>
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">{saved}</p>}
    {data?.support && <p><a className="btn small" href={endpoint + "&download=1"}>지원·패치 보고서 내려받기</a></p>}
    {data?.support && !data.writable && <p>기록은 원래 출시 프로젝트의 Windows ZIP에서 갱신할 수 있습니다.</p>}
    {data?.writable && <details open={issues.length === 0}>
      <summary>이슈 등록</summary>
      <form className="knowledge-form" onSubmit={event => { event.preventDefault(); void save("issue-add", issueInput); }}>
        <label>이슈 제목 <input className="model-select" aria-label="이슈 제목" required maxLength={120} value={issueInput.title}
          onChange={event => setIssueInput(previous => ({ ...previous, title: event.target.value }))} /></label>
        <label>이슈 분류 <select className="model-select" aria-label="이슈 분류" value={issueInput.category}
          onChange={event => setIssueInput(previous => ({ ...previous, category: event.target.value }))}>
          {Object.entries(STEAM_ISSUE_CATEGORIES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>수정 담당자 <input className="model-select" aria-label="수정 담당자" required maxLength={64} value={issueInput.owner}
          onChange={event => setIssueInput(previous => ({ ...previous, owner: event.target.value }))} /></label>
        <label>관찰 또는 재현 절차 <textarea className="model-select" aria-label="관찰 또는 재현 절차" required maxLength={1500} value={issueInput.reproduction}
          onChange={event => setIssueInput(previous => ({ ...previous, reproduction: event.target.value }))} /></label>
        <label>문제 발생 세션 <select className="model-select" aria-label="문제 발생 세션" value={issueInput.sessionId}
          onChange={event => setIssueInput(previous => ({ ...previous, sessionId: event.target.value }))}>
          <option value="">연결 생략</option>{baseline.playtests.map(item => <option value={item.sessionId} key={item.sessionId}>{item.capture === "player" ? "직접" : "자동"} · {item.sessionId.slice(0, 8)}</option>)}
        </select></label>
        <button className="btn small" disabled={busy}>지원 이슈 등록</button>
      </form>
    </details>}
    {issue && <>
      <label>지원 이슈 <select className="model-select" aria-label="지원 이슈" value={issue.id} onChange={event => { setSelected(event.target.value); setCheck(emptyCheck); }}>
        {issues.map(item => <option key={item.id} value={item.id}>{item.title} · {steamIssueStatus(item)}</option>)}
      </select></label>
      <p>{STEAM_ISSUE_CATEGORIES[issue.category]} · {issue.owner} · {steamIssueStatus(issue)}</p>
      <p>{issue.reproduction}</p>
      {issue.incidentSessionId && <p><a className="btn small" href={sessionLink(issue.incidentSessionId)}>문제 발생 세션 내려받기</a></p>}
      {issue.checks.length > 0 && <ul>{issue.checks.map(item => <li key={item.sessionId}>
        {item.kind === "fix" ? "수정 검증" : "원복 연습"} · {item.outcome === "pass" ? "통과" : "실패"} · {item.reviewer} · {item.observation}{" "}
        <a className="btn small" href={sessionLink(item.sessionId)}>세션 {item.sessionId.slice(0, 8)} 내려받기</a>
      </li>)}</ul>}
      {data?.writable && <form className="knowledge-form" onSubmit={event => {
        event.preventDefault(); void save(check.kind === "rollback" ? "rollback-test" : "fix-test", { ...check, issueId: issue.id });
      }}>
        <label>검증 종류 <select className="model-select" aria-label="검증 종류" value={check.kind}
          onChange={event => setCheck(previous => ({ ...previous, kind: event.target.value, sessionId: "" }))}>
          <option value="fix">수정 검증</option><option value="rollback" disabled={!readyToRollback}>이전 ZIP 원복 연습</option>
        </select></label>
        {check.kind === "fix" && <label>수정 후보 <select className="model-select" aria-label="수정 후보" value={check.candidateId} required
          onChange={event => setCheck(previous => ({ ...previous, candidateId: event.target.value, sessionId: "" }))}>
          <option value="">Windows 빌드 선택</option>{others.map(item => <option key={item.id} value={item.id}>{item.build.buildGuid.slice(0, 12)} · {item.localApprovalCurrent ? "내부 승인" : "검토 중"}</option>)}
        </select></label>}
        <label>검증 결과 <select className="model-select" aria-label="검증 결과" value={check.outcome}
          onChange={event => setCheck(previous => ({ ...previous, outcome: event.target.value, sessionId: "" }))}>
          <option value="fail">실패</option><option value="pass">통과</option>
        </select></label>
        {check.kind === "fix" && check.outcome === "pass" && proofBuild && !proofBuild.localApprovalCurrent && <p>수정 빌드의 팀 내부 승인을 먼저 기록하세요.</p>}
        <label>검증 세션 <select className="model-select" aria-label="검증 세션" required value={check.sessionId}
          onChange={event => setCheck(previous => ({ ...previous, sessionId: event.target.value }))}>
          <option value="">플레이 기록 선택</option>{sessions.map(item => <option value={item.sessionId} key={item.sessionId}>{item.capture === "player" ? "직접" : "자동"} · {item.sessionId.slice(0, 8)}</option>)}
        </select></label>
        <label>지원 검토자 <input className="model-select" aria-label="지원 검토자" maxLength={64} required value={check.reviewer}
          onChange={event => setCheck(previous => ({ ...previous, reviewer: event.target.value }))} /></label>
        <label>검증 관찰 <textarea className="model-select" aria-label="검증 관찰" maxLength={1500} required value={check.observation}
          onChange={event => setCheck(previous => ({ ...previous, observation: event.target.value }))} /></label>
        <button className="btn small" disabled={busy || !canCheck}>지원 검증 기록</button>
      </form>}
    </>}
  </details>;
}
