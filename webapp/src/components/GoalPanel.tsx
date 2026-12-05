import { useEffect, useRef, useState } from "react";
import { useVE } from "../store";
import type { GoalPlan, GoalRecord } from "../../server/goal-store.mjs";
import { GoalResults } from "./GoalResults";
import type { HandoffItem } from "../../server/handoff-store.mjs";
import { handoffKinds } from "../../shared/handoff-kinds.mjs";
import { HandoffPanel } from "./HandoffPanel";
import { uiConfirm } from "../lib/dialog";
import { openSubscriptionLogin, type Provider } from "../lib/allocation";
import { GoalContextPreview } from "./GoalContextPreview";
import { GoalReviewPanel } from "./GoalReviewPanel";
import { supervisorVerdict } from "./GoalSupervisorEvidence";
import { goalStatusLabels as states, goalTaskProgress } from "../../server/goal-report.mjs";

const attemptStates = { implementing: "구현 변경안 생성", verifying: "검증 중", passed: "검증·리뷰 통과", failed: "실패 · 수정 필요", interrupted: "중단됨" };
const split = (value: string) => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const blank = (objective = ""): GoalPlan => ({ title: objective.split(/\r?\n/, 1)[0].slice(0, 160), objective, workdir: "", acceptanceCriteria: [], scope: [], testPlan: [],
  roles: { planner: "codex", implementer: "claude", reviewer: "codex" }, limits: { maxAttempts: 10, maxMinutes: 30, repeatedErrorLimit: 3 },
  reviewMode: "staged-v1", requiresVisualEvidence: false, requiresHumanReview: false, unity: { modes: ["EditMode", "PlayMode"] } });

function GoalRoleConnections({ roles }: { roles: GoalPlan["roles"] }) {
  const [details, setDetails] = useState<(Record<Provider, string> & { connected?: Record<Provider, boolean> }) | null>(null);
  const [opening, setOpening] = useState(false);
  const [loginMessage, setLoginMessage] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/subscription-allocation?view=connections", { signal: controller.signal });
        const body = await response.json();
        if (!response.ok || !body.codex || !body.claude) throw new Error(body.error || "구독 연결 상태를 읽지 못했습니다.");
        if (!controller.signal.aborted) setDetails(body);
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "연결 확인 실패");
      }
    })();
    return () => controller.abort();
  }, [refresh]);
  return <section aria-label="목표 담당 연결 상태">
    <h4>목표 담당 연결 상태</h4>
    <div role="status">{error || (!details ? "구독 로그인 확인 중…" :
      (["codex", "claude"] as const).map(provider => {
        const labels = ([["planner", "기획"], ["implementer", "구현"], ["reviewer", "검토"]] as const)
          .filter(([role]) => roles[role] === provider).map(([, label]) => label);
        const name = provider === "codex" ? "Codex" : "Claude";
        return labels.length > 0 && <p key={provider}>{labels.join("·")} 담당 {name} · {details[provider]}{" "}
          {details.connected?.[provider] === false && <button type="button" className="btn small" disabled={opening}
            onClick={async () => { setOpening(true); setLoginMessage(await openSubscriptionLogin(provider)); setOpening(false); }}>{name} 구독 로그인</button>}</p>;
      }))}</div>
    <button type="button" className="btn small" disabled={!details && !error}
      onClick={() => { setDetails(null); setError(""); setLoginMessage(""); setRefresh(value => value + 1); }}>구독 연결 다시 확인</button>
    {loginMessage && <p role="status">{loginMessage}</p>}
  </section>;
}

export function GoalPanel({ initialGoalId, requestKey, initialObjective = "" }: { initialGoalId?: string; requestKey?: number; initialObjective?: string }) {
  const project = useVE(state => state.activeProject);
  const openingDraft = useRef({ project, objective: initialGoalId ? "" : initialObjective });
  const [goals, setGoals] = useState<GoalRecord[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState(() => blank(openingDraft.current.objective));
  const [editing, setEditing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);
  const [acknowledgeUnknown, setAcknowledgeUnknown] = useState(false);
  const [snapshotResult, setSnapshot] = useState<{ owner: string; revision: string; files: { path: string; sha256: string }[] } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const resultsRef = useRef<HTMLDivElement>(null);
  const requested = useRef("");
  const [connectionMessage, setConnectionMessage] = useState("");
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [comparisonResult, setComparison] = useState<any>(null);
  const [checkItem, setCheckItem] = useState("");
  const [checkPath, setCheckPath] = useState("");
  const [checkExcerpt, setCheckExcerpt] = useState("");
  const [seedVersion, setSeedVersion] = useState(0);
  const checkpointKey = "ve-goal-checkpoint:" + project;
  const [checkpoint, setCheckpoint] = useState<GoalPlan | null>(null);
  useEffect(() => {
    function readCheckpoint() {
      try {
        const raw = localStorage.getItem(checkpointKey);
        const plan = raw ? JSON.parse(raw) : null;
        setCheckpoint(plan && typeof plan.title === "string" && typeof plan.objective === "string" &&
          Array.isArray(plan.scope) && Array.isArray(plan.testPlan) && Array.isArray(plan.acceptanceCriteria) &&
          plan.roles && plan.limits ? plan : null);
      } catch { setCheckpoint(null); }
    }
    readCheckpoint();
    const sync = (event: StorageEvent) => { if (event.key === checkpointKey || event.key === null) readCheckpoint(); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [checkpointKey]);
  const epoch = useRef(0);
  const snapshotRequest = useRef(0);
  const listRequest = useRef(0);
  const defaultDirectory = useRef("");
  const allowDefaultDirectory = useRef(true);
  const currentProject = useRef(project); currentProject.current = project;
  const goal = goals.find(item => item.id === selected);
  const progress = goal && goalTaskProgress(goal);
  const [fileCheck, setFileCheck] = useState<{ key: string; audit: NonNullable<GoalRecord["supervisor"]> }>();
  const checkKey = JSON.stringify([project, goal?.id, goal?.revision]);
  const recheck = fileCheck?.key === checkKey ? fileCheck.audit : undefined;
  const snapshotOwner = JSON.stringify([project, goal?.id, goal?.revision, editing]);
  const comparison = comparisonResult?.owner === snapshotOwner ? comparisonResult.data : null;
  const snapshot = snapshotResult?.owner === snapshotOwner ? snapshotResult : null;
  useEffect(() => {
    setSnapshot(null); setComparison(null); setCheckItem(""); setCheckPath(""); setCheckExcerpt("");
    return () => { snapshotRequest.current++; };
  }, [snapshotOwner]);
  useEffect(() => { setAcknowledgeUnknown(false); }, [project, selected, goal?.stopInfo?.at]);
  const url = `/api/goals?project=${encodeURIComponent(project)}`;
  const request = async (suffix = "", body?: unknown) => {
    const response = await fetch(url + suffix, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || `요청 실패 (${response.status})`);
    return data;
  };
  const reload = async () => {
    const at = epoch.current;
    const sequence = ++listRequest.current;
    const data = await request();
    if (at !== epoch.current || sequence !== listRequest.current) return;
    setGoals(data.goals);
    setLoaded(true);
  };
  useEffect(() => {
    setConnectionMessage(""); setComparison(null); setHandoffOpen(false); setLoaded(false); requested.current = "";
    if (openingDraft.current.project !== project) openingDraft.current.objective = "";
    defaultDirectory.current = ""; allowDefaultDirectory.current = true;
    epoch.current += 1; setSelected(null); setGoals([]); setDraft(blank(openingDraft.current.objective)); setEditing(true); setSnapshot(null); setConsent(false); setError("");
    if (!project) return;
    const at = epoch.current;
    void reload().catch(error => { if (at === epoch.current) setError(error.message); });
    void request("&diagnostics=1").then(data => {
      if (at !== epoch.current || typeof data.workdir !== "string") return;
      defaultDirectory.current = data.workdir;
      if (allowDefaultDirectory.current) setDraft(value => value.workdir ? value : { ...value, workdir: data.workdir });
    }).catch(() => {});
    let loading = false;
    const timer = setInterval(() => {
      if (loading) return;
      loading = true;
      void reload().catch(error => { if (at === epoch.current) setError(error.message); }).finally(() => { loading = false; });
    }, 2500);
    return () => { clearInterval(timer); epoch.current += 1; };
  }, [project]);
  useEffect(() => {
    if (!initialGoalId || !loaded) return;
    const key = `${project}/${initialGoalId}/${requestKey}`;
    if (requested.current === key) return;
    requested.current = key;
    const item = goals.find(goal => goal.id === initialGoalId);
    if (!item) { setError("요청한 목표가 없습니다. 삭제·복원 여부를 확인하세요."); return; }
    allowDefaultDirectory.current = false;
    setSelected(item.id); setDraft(item.plan); setEditing(false); setSnapshot(null); setConsent(false); setError(""); setComparison(null);
  }, [initialGoalId, requestKey, project, goals, loaded]);
  useEffect(() => {
    if (!initialGoalId || selected !== initialGoalId || editing) return;
    const frame = requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [initialGoalId, requestKey, selected, editing]);
  const readSnapshot = async () => {
    if (!goal) return;
    const sequence = ++snapshotRequest.current;
    setSnapshot(null); setError("");
    try {
      const data = await request(`&id=${goal.id}&snapshot=1`);
      if (sequence === snapshotRequest.current) setSnapshot({ ...data.snapshot, owner: snapshotOwner });
    } catch (error) {
      if (sequence === snapshotRequest.current) setError(error instanceof Error ? error.message : "파일 버전을 읽지 못했습니다.");
    }
  };
  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    if (busy) return;
    const atProject = project;
    setBusy(true); setError(""); setConnectionMessage("");
    try {
      const data = await request("", { action, id: goal?.id, expectedRevision: goal?.revision, planHash: goal?.planHash, ...extra });
      if (currentProject.current !== atProject) return;
      if (data.message) setConnectionMessage(data.message);
      if (data.comparison) setComparison({ owner: snapshotOwner, data: data.comparison });
      if (data.goal) { allowDefaultDirectory.current = false; setSelected(data.goal.id); setDraft(data.goal.plan); setEditing(false); }
      setSnapshot(null);
      await reload();
    } catch (error: any) { if (currentProject.current === atProject) setError(error.message); }
    finally { setBusy(false); }
  };
  if (!project) return <p>먼저 프로젝트를 선택하세요.</p>;
  return <div className="devtask-log">
    <h3>🎯 목표 작업판</h3>
    <details open={handoffOpen} onToggle={event => setHandoffOpen(event.currentTarget.open)}><summary>📥 다른 AI 개발 대화 가져오기 · 인수인계</summary><HandoffPanel key={project} project={project} onGoalSeed={async seed => {
      if (editing && draft.objective && !await uiConfirm("현재 작성 중인 목표 초안을 새 인수인계 초안으로 바꿀까요? 저장된 목표는 보존됩니다.")) return;
      setSelected(null); setDraft({ ...blank(), ...seed, workdir: draft.workdir }); setEditing(true); setConsent(false); setComparison(null); setHandoffOpen(false); setError("");
      setSeedVersion(value => value + 1);
      setConnectionMessage("인수인계를 목표 초안으로 가져왔습니다. 작업 범위·완료 조건·검증 계획을 확인하고 저장하세요. 아직 실행하지 않았습니다.");
    }} /></details>
    <p className="dim">목표와 수정 범위를 승인하면 구독 AI가 작업을 나누고, Unity 검사와 리뷰 결과에 따라 수정합니다. 창을 닫아도 서버의 실행은 계속됩니다.</p>
    <div className="onb-ready-actions">
      <select className="knowledge-title" aria-label="저장한 목표" value={selected || ""} disabled={busy} onChange={event => {
        const item = goals.find(value => value.id === event.target.value);
        allowDefaultDirectory.current = !item;
        setSelected(item?.id || null); setDraft(item?.plan || { ...blank(), workdir: defaultDirectory.current }); setEditing(!item); setSnapshot(null); setConsent(false); setError(""); setConnectionMessage(""); setComparison(null);
      }}>
        <option value="">새 목표</option>
        {goals.map(item => <option key={item.id} value={item.id}>{states[item.status]} · {item.plan.title}</option>)}
      </select>
      {goal && <button className="btn small" disabled={busy || !["draft", "approved"].includes(goal.status) || goal.attempts.length > 0} onClick={() => setEditing(true)}>초안 수정</button>}
      <button className="btn small" disabled={busy} onClick={() => void reload().catch(error => setError(error.message))}>새로고침</button>
    </div>
    {error && <p role="alert" className="ds-err">{error}</p>}
    {connectionMessage && <p role="status">{connectionMessage}</p>}
    <GoalRoleConnections roles={editing || !goal ? draft.roles : goal.plan.roles} />
    {draft.handoff && <p className="dim">인수인계 출처: {draft.handoff.id.slice(0, 22)}… / 버전 {draft.handoff.revision} / 승인 항목 {draft.handoff.itemIds.length}개. 원문 전체 대신 이 항목만 선택한 AI에 전달합니다.</p>}
    {editing ? <fieldset className="knowledge-form" disabled={busy}>
      <legend>목표 · 승인할 작업 범위</legend>
      <label>검토 방식<select aria-label="목표 검토 방식" value={draft.reviewMode || "basic"} onChange={event => setDraft({ ...draft, reviewMode: event.target.value as GoalPlan["reviewMode"] })}>
        <option value="staged-v1">두 단계 · 요구사항 확인 후 코드 품질 검토</option><option value="basic">기본 · 통합 리뷰</option>
      </select></label>
      <p>두 단계 검토는 테스트 통과 시 시도당 최대 2회 AI를 호출합니다. 요구사항이 미충족·미확인이면 품질 검토를 생략합니다. 기존 구독·시간 한도 안에서 실행하며 Octopus 설치는 필요하지 않습니다.</p>
      <label>제목<input className="onb-key" aria-label="목표 제목" value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
      <label>목표<textarea className="onb-key" aria-label="목표 내용" rows={3} value={draft.objective} onChange={event => setDraft({ ...draft, objective: event.target.value })} /></label>
      <label>프로젝트 절대 경로<input className="onb-key" aria-label="목표 프로젝트 경로" value={draft.workdir} onChange={event => { allowDefaultDirectory.current = false; setDraft({ ...draft, workdir: event.target.value }); }} /></label>
      <label>완료 조건 · 한 줄에 하나<textarea className="onb-key" aria-label="목표 완료 조건" rows={3} defaultValue={draft.acceptanceCriteria.join("\n")} key={`criteria-${selected}-${editing}-${draft.handoff?.id || ""}-${seedVersion}`} onBlur={event => setDraft(value => ({ ...value, acceptanceCriteria: split(event.target.value) }))} /></label>
      <label>수정할 상대 파일/폴더 경로 · 한 줄에 하나<textarea className="onb-key" aria-label="목표 수정 범위" placeholder="Assets/Scripts/Player.cs" rows={2} defaultValue={draft.scope.join("\n")} key={`scope-${selected}-${editing}-${draft.handoff?.id || ""}-${seedVersion}`} onBlur={event => setDraft(value => ({ ...value, scope: split(event.target.value) }))} /></label>
      <label>검증 계획 · 한 줄에 하나<textarea className="onb-key" aria-label="목표 검증 계획" rows={2} defaultValue={draft.testPlan.join("\n")} key={`tests-${selected}-${editing}-${draft.handoff?.id || ""}-${seedVersion}`} onBlur={event => setDraft(value => ({ ...value, testPlan: split(event.target.value) }))} /></label>
      <fieldset className="knowledge-form">
        <legend>완료 감독 · 호스트 검사</legend>
        <p>감독은 완료 판정 전에 파일과 테스트 증거를 대조합니다. 꼭 필요한 결과물이 있으면 아래에 한 줄씩 지정하세요.</p>
        <label>필수 결과 파일 · 선택<textarea className="onb-key" rows={2} aria-label="감독 필수 결과 파일"
          placeholder="Assets/Scripts/Player.cs" defaultValue={(draft.expectedFiles || []).join("\n")}
          key={`supervisor-files-${selected}-${seedVersion}`}
          onBlur={event => { const files = split(event.target.value); setDraft(value => ({ ...value, expectedFiles: files.length ? files : undefined })); }} /></label>
        <label>필수 실행 테스트 · 선택<textarea className="onb-key" rows={2} aria-label="감독 필수 실행 테스트"
          placeholder={"EditMode\nMyGame.Tests.PlayerTests.StopsWhenReleased"} defaultValue={(draft.expectedTests || []).join("\n")}
          key={`supervisor-tests-${selected}-${seedVersion}`}
          onBlur={event => { const tests = split(event.target.value); setDraft(value => ({ ...value, expectedTests: tests.length ? tests : undefined })); }} /></label>
        <p className="dim">파일은 수정 범위 안의 상대 경로로, 테스트는 Unity 모드(EditMode·PlayMode) 또는 NUnit 전체 테스트 이름으로 입력하세요.</p>
      </fieldset>
      <div className="onb-ready-actions">
        {([['planner', '계획'], ['implementer', '구현'], ['reviewer', '검토']] as const).map(([role, label]) => <label key={role}>{label} <select className="knowledge-title" aria-label={`${label} 구독 제공자`} value={draft.roles[role]} onChange={event => setDraft({ ...draft, roles: { ...draft.roles, [role]: event.target.value } })}><option value="codex">Codex</option><option value="claude">Claude</option></select></label>)}
        <label>시도 한도 <input className="onb-key" aria-label="최대 구현 시도" type="number" min={1} max={100} value={draft.limits.maxAttempts} onChange={event => setDraft({ ...draft, limits: { ...draft.limits, maxAttempts: Number(event.target.value) } })} /></label>
        <label>시간 한도(분) <input className="onb-key" aria-label="최대 실행 시간" type="number" min={1} max={480} value={draft.limits.maxMinutes} onChange={event => setDraft({ ...draft, limits: { ...draft.limits, maxMinutes: Number(event.target.value) } })} /></label>
      </div>
      <p>Unity 검증 모드: {(["EditMode", "PlayMode"] as const).map(mode => <label key={mode}><input type="checkbox" checked={draft.unity?.modes.includes(mode)} onChange={event => setDraft({ ...draft, unity: { modes: event.target.checked ? [...(draft.unity?.modes || []), mode] : (draft.unity?.modes || []).filter(value => value !== mode) } })} />{mode} </label>)}</p>
      <label><input type="checkbox" checked={draft.requiresVisualEvidence} onChange={event => setDraft({ ...draft, requiresVisualEvidence: event.target.checked })} />실행 화면 증거 필요</label>{" "}
      <label><input type="checkbox" checked={draft.requiresHumanReview} onChange={event => setDraft({ ...draft, requiresHumanReview: event.target.checked })} />재미·조작감 등 사용자 확인 필요</label>
      <p><button className="btn primary" onClick={() => void act(goal ? "update" : "create", { plan: draft })}>목표 초안 저장</button></p>
      {!selected && <div className="onb-ready-actions">
        <button type="button" className="btn small" onClick={() => {
          try {
            localStorage.setItem(checkpointKey, JSON.stringify(draft));
            setCheckpoint(draft);
            setConnectionMessage("이 프로젝트의 작성 내용을 이 기기에 임시 저장했습니다.");
          } catch { setError("이 기기에 작성 내용을 임시 저장하지 못했습니다."); }
        }}>이 기기에 임시 저장</button>
        {checkpoint && <>
          <button type="button" className="btn small" onClick={async () => {
            if (!await uiConfirm("현재 입력 내용을 이 프로젝트의 임시본으로 바꿀까요?") || currentProject.current !== project) return;
            allowDefaultDirectory.current = false;
            setDraft(checkpoint); setSeedVersion(value => value + 1); setConsent(false); setError("");
            setConnectionMessage("임시본을 불러왔습니다. 내용을 확인한 뒤 목표 초안을 저장하세요.");
          }}>임시본 불러오기 · {checkpoint.title || "제목 없음"}</button>
          <button type="button" className="btn small" onClick={async () => {
            if (!await uiConfirm("이 기기에 보관한 임시본을 삭제할까요?") || currentProject.current !== project) return;
            try {
              localStorage.removeItem(checkpointKey); setCheckpoint(null); setConnectionMessage("임시본을 삭제했습니다.");
            } catch { setError("임시본을 삭제하지 못했습니다."); }
          }}>임시본 삭제</button>
        </>}
      </div>}
    </fieldset> : goal && <>
      <h4>{goal.plan.title} · {states[goal.status]}</h4>
      <p>{goal.plan.objective}</p>
      <p className="dim">{goal.plan.workdir}<br />수정 범위: {goal.plan.scope.join(", ")}<br />계획 {goal.plan.roles.planner} · 구현 {goal.plan.roles.implementer} · 검토 {goal.plan.roles.reviewer}<br />구현 시도 {goal.attempts.length}/{goal.plan.limits.maxAttempts}회 · 누적 {Math.ceil((goal.elapsedMs || 0) / 60000)}/{goal.plan.limits.maxMinutes}분</p>
      <ol>{goal.plan.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
      <section className="knowledge-form" aria-label="완료 감독">
        <h4>완료 감독 · 호스트 검사</h4>
        {progress && <p role="status">{progress.label}</p>}
        {goal.tasks.length > 0 && <progress aria-label="완료 당시 감독과 테스트가 확인된 작업" value={progress?.verifiedIds.length} max={goal.tasks.length} />}
        <p>실행 당시 판정 · <strong>{supervisorVerdict(goal.supervisor)}</strong>{goal.supervisor && <> · {new Date(goal.supervisor.checkedAt).toLocaleString("ko-KR")}</>}</p>
        {goal.supervisor && <p role="status">현재 파일 재대조 · {recheck
          ? <><strong>{supervisorVerdict(recheck)}</strong> · {new Date(recheck.checkedAt).toLocaleString("ko-KR")}{recheck.findings.length > 0 && <> · 확인할 항목 {recheck.findings.length}개</>}</>
          : "결과와 근거에서 저장된 테스트와 현재 파일을 대조하세요."}</p>}
        <p>감독은 완료 조건과 저장된 파일·테스트 근거를 대조합니다. 누락되거나 실행되지 않은 항목은 결과 보고서에서 확인할 수 있습니다.</p>
        {((goal.plan.expectedFiles?.length || 0) + (goal.plan.expectedTests?.length || 0) > 0) && <details>
          <summary>이 목표에 지정한 필수 파일·테스트</summary>
          <ul>{goal.plan.expectedFiles?.map(file => <li key={`file-${file}`}>파일 · <code>{file}</code></li>)}
            {goal.plan.expectedTests?.map(test => <li key={`test-${test}`}>테스트 · <code>{test}</code></li>)}</ul>
        </details>}
        <button type="button" className="btn small" onClick={() => resultsRef.current?.focus()}>감독 결과와 근거 보기</button>
      </section>
      <GoalContextPreview key={`${project}/${goal.id}`} goal={goal} />
      {goal.plan.handoff && <details><summary>인수인계 주장과 현재 코드 대조</summary>
        <p>현재 목표 범위의 파일과 승인 항목을 이 PC에서만 읽습니다. 파일·문자열 일치는 구현 완료나 테스트 통과를 의미하지 않습니다.</p>
        <button className="btn" disabled={busy} onClick={() => void act("compare-handoff")}>승인 항목·현재 파일 읽기</button>
        {comparison && <><p>{comparison.notice}</p><p>파일 버전 {comparison.workspaceRevision.slice(0, 16)} · {new Date(comparison.checkedAt).toLocaleString()}</p>
          {comparison.claims.map((item: HandoffItem) => <p key={item.id}>{handoffKinds[item.kind]} · {item.id} · {item.text} · 출처 {item.source.messageId}:{item.source.line} · 미검증</p>)}
          {comparison.files.map((file: any) => <details key={file.path}><summary>{file.path} · {file.sha256.slice(0, 12)}{file.truncated ? " · 일부 표시" : ""}</summary><pre className="ds-result">{file.text || "텍스트 미리보기 없음"}</pre></details>)}
          <label>대조 항목<select className="knowledge-title" value={checkItem} onChange={e => setCheckItem(e.target.value)}><option value="">선택</option>{comparison.claims.map((item: HandoffItem) => <option key={item.id} value={item.id}>{handoffKinds[item.kind]} · {item.id} · {item.text.slice(0, 50)}</option>)}</select></label>
          <label>범위 안 상대 파일 경로<input className="onb-key" value={checkPath} onChange={e => setCheckPath(e.target.value)} /></label>
          <label>확인할 문자열 · 선택<input className="onb-key" value={checkExcerpt} onChange={e => setCheckExcerpt(e.target.value)} /></label>
          <button className="btn" disabled={busy || !checkItem || !checkPath} onClick={() => void act("compare-handoff", { checks: [{ itemId: checkItem, path: checkPath, ...(checkExcerpt ? { excerpt: checkExcerpt } : {}) }] })}>파일 존재·문자열 대조</button>
          {comparison.facts.map((fact: any, i: number) => <div key={i}>
            <p>{fact.itemId} · {fact.path} · 파일 {fact.fileExists ? "있음" : "없음"}</p>
            {fact.excerpt && <><blockquote>{fact.excerpt}</blockquote><p>{fact.excerptMatches === null ? "문자열 대조 미확인" : fact.excerptMatches ? `첫 일치 위치 · 코드 ${fact.matchLine}줄` : "문자열 불일치"}</p></>}
            <p>{fact.explanation}</p>
          </div>)}
        </>}
      </details>}
      {goal.stopReason && <p role="status">⏸ {goal.stopReason}</p>}
      <GoalReviewPanel key={`review-${project}/${goal.id}`} goal={goal} onChange={reload} />
      <div className="onb-ready-actions">
        <button className="btn" disabled={busy || goal.status === "running"} onClick={() => void act("check-unity")}>Unity 연결 확인 · AI 사용 없음</button>
        {goal.status === "draft" && <button className="btn primary" disabled={busy} onClick={() => void act("approve")}>범위·완료 조건 승인</button>}
        {["approved", "paused", "interrupted"].includes(goal.status) && <>
          <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />구독 사용 및 위 범위의 코드·목표를 선택한 AI에 전송하는 데 동의</label>
          {goal.stopInfo && <div role="status"><p>{goal.stopInfo.label} · {goal.stopInfo.provider || "호스트"} · {goal.stopInfo.stage}</p><p>{goal.stopInfo.nextAction}</p></div>}
          {goal.stopInfo?.outcome === "unknown" && <label><input type="checkbox" checked={acknowledgeUnknown} onChange={event => setAcknowledgeUnknown(event.target.checked)} />저장된 결과와 사용량을 확인했으며, 추가 구독 사용량이 발생할 수 있는 새 시도에 동의합니다.</label>}
          <button className="btn primary" disabled={busy || !consent || !goal.approval || goal.stopInfo?.outcome === "unknown" && !acknowledgeUnknown} onClick={() => void act("start", { allowSubscription: true, acknowledgeUnknownOutcome: acknowledgeUnknown })}>{goal.attempts.length ? "이어하기" : "목표 시작"}</button>
        </>}
        {goal.status === "running" && <button className="btn" disabled={busy} onClick={() => void act("pause")}>일시정지 요청</button>}
        {!["completed", "canceled"].includes(goal.status) && <button className="btn" disabled={busy} onClick={() => void act("cancel")}>취소 · 적용한 변경 보존</button>}
        {["running", "paused", "interrupted"].includes(goal.status) && <button className="btn" disabled={busy} onClick={() => void act("recover")}>종료된 실행 복구 확인</button>}
      </div>
      {["paused", "interrupted"].includes(goal.status) && <details>
        <summary>현재 파일 확인 · 한도 연장 · 재승인</summary>
        <button className="btn small" onClick={() => void readSnapshot()}>현재 파일 버전 확인</button>
        {snapshot && <><ul>{snapshot.files.map(file => <li key={file.path}>{file.path} · {file.sha256.slice(0, 12)}</li>)}</ul>
          <label>시도 한도<input type="number" min={goal.plan.limits.maxAttempts} max={100} value={draft.limits.maxAttempts} onChange={event => setDraft({ ...draft, limits: { ...draft.limits, maxAttempts: Number(event.target.value) } })} /></label>
          <label>시간 한도(분)<input type="number" min={goal.plan.limits.maxMinutes} max={480} value={draft.limits.maxMinutes} onChange={event => setDraft({ ...draft, limits: { ...draft.limits, maxMinutes: Number(event.target.value) } })} /></label>
          <button className="btn" disabled={busy} onClick={() => void act("reapprove", { workspaceRevision: snapshot.revision, limits: draft.limits })}>현재 파일·한도 확인 후 재승인</button></>}
      </details>}
      <p>검토 방식: {goal.plan.reviewMode === "staged-v1" ? "요구사항 → 코드 품질 · 시도당 최대 2회" : "기본 통합 리뷰 · 시도당 최대 1회"}. {goal.plan.roles.implementer === goal.plan.roles.reviewer ? "구현·검토가 같은 제공자이므로 제공자 간 독립 검토는 아닙니다." : "구현·검토 제공자를 분리합니다. 모델의 독립성이나 검토 정확성을 보장하지는 않습니다."}</p>
      <h4>작업 · 검증 증거</h4>
      {!goal.tasks.length && <p className="dim">시작 후 작업 분할 결과가 표시됩니다.</p>}
      {goal.tasks.map(task => <details key={task.id} open={task.status === "running"}><summary>{task.status === "completed"
        ? (progress?.verifiedIds.includes(task.id) ? "✓" : "완료 근거 확인 필요 ·") : task.status === "running" ? "▶" : "○"} {task.title}</summary>
        {goal.attempts.filter(attempt => attempt.taskId === task.id).map(attempt => <div key={attempt.id}>
          <p>{attempt.provider} · {attemptStates[attempt.status]} · {attempt.changedFiles?.length || 0}개 파일 {attempt.error || ""}</p>
          <ul>{attempt.changedFiles?.map(file => <li key={file.path}>{file.path}</li>)}</ul>
          {goal.evidence.filter(proof => proof.attemptId === attempt.id).map(proof => <p key={proof.id}>{proof.accepted ? "✓ 검증 통과" : "⚠ 검증 미완료"} · {proof.summary}</p>)}
        </div>)}
      </details>)}
      <div ref={resultsRef} tabIndex={-1} aria-label="목표 결과"><GoalResults key={`${project}/${goal.id}`} goal={goal}
        recheck={recheck} setRecheck={audit => setFileCheck(audit ? { key: checkKey, audit } : undefined)} /></div>
      <details><summary>진행 기록 ({goal.events.length})</summary><ol>{goal.events.map(item => <li key={item.sequence}>{new Date(item.at).toLocaleTimeString()} · {item.detail}</li>)}</ol></details>
    </>}
  </div>;
}
