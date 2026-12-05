import { useEffect, useRef, useState } from "react";
import { useVE } from "../store";
import { AGENT_MAP, DEV_TEAM } from "../lib/agents";
import { runDevTask, runDevMeeting, completionLabel, type DevEngine, type DevStep } from "../lib/devtask";
import { fetchMcp } from "../lib/mcp";
import { notify } from "../lib/notify";
import { UnityPreviewPane } from "./UnityPreviewPane";
import { GoalPanel } from "./GoalPanel";
import { classifySimpleRequest } from "../../shared/simple-routing.mjs";

/**
 * 개발 작업 패널 — 개발팀 에이전트에게 실제 작업을 시킨다.
 * 목표 작업판과 단발 파일 구현은 서로 다른 실행 경로를 사용한다.
 */
export function DevTaskPanel({
  agentId,
  onClose,
  initialTask,
  autoMeeting,
  unityMode = false,
  initialGoal = false,
  initialGoalId,
  initialGoalRequest,
}: {
  agentId: string;
  onClose: () => void;
  initialTask?: string;
  autoMeeting?: boolean;
  unityMode?: boolean;
  initialGoal?: boolean;
  initialGoalId?: string;
  initialGoalRequest?: number;
}) {
  const a = AGENT_MAP[agentId];
  const project = useVE(state => state.activeProject);
  const [drafts, setDrafts] = useState(() => new Map([[project, initialTask ?? ""]]));
  const task = drafts.get(project) ?? "";
  const [runProject, setRunProject] = useState(project);
  const [runSteps, setSteps] = useState<DevStep[]>([]);
  const steps = runProject === project ? runSteps : [];
  const [running, setRunning] = useState(false);
  const [evaluationProject, setEvaluationProject] = useState<string | null>(null);
  const publicEvaluation = evaluationProject === project;
  useEffect(() => setEvaluationProject(null), [project]);
  const [newRequestDraft, setNewRequestDraft] = useState(false);
  const [goalMode, setGoalMode] = useState(initialGoal);
  useEffect(() => { if (initialGoalId && !running) { setNewRequestDraft(false); setGoalMode(true); } }, [initialGoalId, initialGoalRequest, running]);
  const [meetingMode, setMeetingMode] = useState(!!autoMeeting);
  const [engine, setEngine] = useState<DevEngine>(() => {
    const saved = localStorage.getItem("ve-dev-engine");
    return saved === "claude" || saved === "codex" || saved === "provider" || saved === "subscription" ? saved : "subscription";
  });
  const [mcpInfo, setMcpInfo] = useState("");
  const simpleText = engine === "subscription" && Boolean(classifySimpleRequest(task));
  const useMeeting = engine !== "subscription" && meetingMode;
  const teamImplementation = engine === "subscription" && !simpleText;
  const targetGoalId = newRequestDraft ? undefined : initialGoalId;
  const goalObjective = !targetGoalId ? task.trim() : "";
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (goalMode || engine !== "provider") return;
    let active = true;
    setMcpInfo("배정 도구 조회 중…");
    void fetchMcp(agentId).then(result => {
      if (active) setMcpInfo(result.error ? "배정 도구 조회 실패" : result.tools.length
        ? `배정 도구 ${result.tools.length}개` : "배정 도구 없음 · MCP 패널에서 연결 확인");
    });
    return () => { active = false; };
  }, [goalMode, engine, agentId, project]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !running && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [steps.length]);

  const run = async () => {
    if (!task.trim() || running || useVE.getState().activeProject !== project) return;
    if (teamImplementation) {
      setNewRequestDraft(true);
      setGoalMode(true);
      return;
    }
    setRunProject(project);
    setSteps([]);
    setRunning(true);
    const onStep = (s: DevStep) => {
      setSteps((prev) => [...prev, s]);
      if (s.kind === "done") {
        void notify(completionLabel(s), s.final || task.trim());
      }
    };
    try {
      if (useMeeting) await runDevMeeting(agentId, task.trim(), onStep, engine, simpleText && publicEvaluation);
      else await runDevTask(agentId, task.trim(), onStep, undefined, engine, simpleText && publicEvaluation);
    } catch (e: any) {
      setSteps((prev) => [...prev, { kind: "error", text: String(e?.message ?? e) }]);
    }
    setRunning(false);
    setEvaluationProject(null);
  };

  return (
    <div className="doc-viewer" onClick={(e) => e.target === e.currentTarget && !running && onClose()}>
      <div className={`doc-window devtask-panel ${unityMode ? "unity-workspace" : ""}`}>
        <div className="doc-head">
          <div className="head-meta">
            <div className="head-name">
              {goalMode ? "🎯 목표 작업판 · 실행 결과" : unityMode ? "🎮 Unity 개발 워크스페이스" : `${a?.emoji ?? ""} ${a?.name ?? "개발자"} — 개발 작업`}
            </div>
            <div className="head-role dim">
              {goalMode ? "승인 범위·담당 AI·검증 증거·보고서를 목표별로 확인합니다"
                : engine === "provider" ? `MCP/API 제공자 · ${mcpInfo}`
                : engine === "claude" ? "Claude 단발 작업은 읽기 전용입니다. 구현은 목표 작업판에서 진행하세요."
                : engine === "codex" ? "Codex가 지정한 작업 폴더에서 파일을 수정할 수 있습니다."
                : "간단한 작업은 역할별 모델로 처리하고, 구현은 목표 작업판에서 진행합니다."}
            </div>
          </div>
          <button className="btn small" onClick={onClose} disabled={running} title="닫기 (Esc)">
            ✕ 닫기
          </button>
        </div>

        <div className="devtask-run"><button className="btn" disabled={running} onClick={() => setGoalMode(!goalMode)}>{goalMode ? "단발 개발 작업으로" : goalObjective ? "이 요청으로 목표 초안 작성" : "🎯 목표 작업판 · Codex 기획·검토 / Claude 구현"}</button></div>

        <div className="devtask-workspace-body">
          <div className="devtask-control-column">
            {goalMode ? <GoalPanel key={JSON.stringify([project, targetGoalId, initialGoalRequest])} initialObjective={goalObjective} initialGoalId={targetGoalId} requestKey={initialGoalRequest} /> : <>
            <div className="art-form">
              <textarea
                value={task}
                onChange={(e) => { const value = e.target.value; setDrafts(previous => new Map(previous).set(project, value)); setEvaluationProject(null); }}
                placeholder={'작업을 지시하세요 — 예: "플레이어 이동 코드를 점검하고 WebGL 입력 문제를 수정해줘"'}
                rows={unityMode ? 4 : 2}
                disabled={running}
              />
              <div className="devtask-run">
                <label className="devtask-mode" title="자동 배정은 요약·태깅 같은 텍스트 요청을 역할별 경로로 보내고, 복합 구현은 Codex 기획·Claude 구현·Codex 검토를 사용하는 목표 초안으로 엽니다.">
                  실행 엔진{" "}
                  <select
                    value={engine}
                    onChange={(e) => {
                      const next = e.target.value as DevEngine;
                      setEngine(next);
                      localStorage.setItem("ve-dev-engine", next);
                    }}
                    disabled={running}
                  >
                    <option value="subscription">역할별 자동 배정 · 로컬 / NVIDIA / 구독</option>
                    <option value="codex">Codex 구독 · 구현</option>
                    <option value="claude">Claude 구독 · 읽기 전용</option>
                    <option value="provider">MCP/API 제공자 · 고급</option>
                  </select>
                </label>
                {engine !== "subscription" && <label className="devtask-mode" title="구현 시도 → 코드 리뷰 → 테스트 검토 의견 순서로 진행합니다. AI 검토 의견만으로 실제 테스트 통과를 보장하지 않습니다.">
                  <input type="checkbox" checked={meetingMode} onChange={(e) => setMeetingMode(e.target.checked)} disabled={running} />
                  🤝 회의 모드
                </label>}
                <button className="btn primary" onClick={() => void run()} disabled={running || !task.trim()}>
                  {running ? "작업 중…" : teamImplementation ? "구현 목표 초안 열기" : useMeeting ? "🤝 개발 회의 시작" : "▶ 작업 시작"}
                </button>
              </div>
              {engine === "subscription" && !simpleText && task.trim() && <p>
                목표 작업판에서 Codex 기획 → Claude 구현 → Codex 검토의 작업 범위와 검증 계획을 확인합니다.
              </p>}
              {simpleText && <label>
                <input type="checkbox" checked={publicEvaluation} disabled={running} onChange={event => setEvaluationProject(event.target.checked ? project : null)} />
                공개 가능한 비기밀 자료이며 내 계정의 무료 평가 이용 조건을 확인했습니다. 이번 입력의 NVIDIA 전송을 허용합니다.
              </label>}
            </div>

            <div className="devtask-log">
              {steps.length === 0 && !running && (
                <div className="empty-hint">
                  {unityMode
                    ? "Unity 프로젝트와 Codex 작업 폴더를 같은 경로로 연결한 뒤 작업을 시작하세요. WebGL 빌드는 오른쪽에서 계속 확인할 수 있습니다."
                    : "텍스트만 다룰 때는 ‘다음 메모를 요약해줘: …’처럼 입력하세요. 구현 요청은 작업 폴더에 연결된 개발 경로를 사용합니다."}
                </div>
              )}
              {steps.map((s, i) => (
                <div key={i} className={`devstep k-${s.kind}`}>
                  {s.kind === "phase" && <div className="ds-phase">{s.text}</div>}
                  {s.kind === "task" && <div className="ds-task">📋 {s.text}</div>}
                  {s.kind === "say" && (
                    <div className="ds-say">
                      {s.agent && <b className="ds-agent">{AGENT_MAP[s.agent]?.emoji} {AGENT_MAP[s.agent]?.name}</b>}
                      {s.text}
                    </div>
                  )}
                  {s.kind === "tool" && (
                    <div className="ds-tool">
                      🔧 <code>{s.server}·{s.name}</code>
                      <span className="dim"> {(JSON.stringify(s.args) ?? "").slice(0, 120)}</span>
                    </div>
                  )}
                  {s.kind === "toolResult" && (
                    <pre className={`ds-result ${s.isError ? "err" : ""}`}>{(s.isError ? "⚠️ " : "✓ ") + (s.text ?? "")}</pre>
                  )}
                  {s.kind === "done" && <div className="ds-done">
                    <b>{completionLabel(s)}</b><div>{s.final}</div>
                    {!s.textProvider && s.verification === "not_run" && <div>
                      <p>이 작업에서 호스트가 확인한 테스트 결과가 없습니다. 목표 작업판에서 필요한 파일과 테스트를 지정해 감독에게 검증을 맡길 수 있습니다.</p>
                      <button className="btn small" disabled={running} onClick={() => setGoalMode(true)}>감독 검증 작업판 열기</button>
                    </div>}
                  </div>}
                  {s.kind === "error" && <div className="ds-err">⚠️ {s.text}</div>}
                </div>
              ))}
              {running && <div className="devstep dim"><span className="spinner" /> 진행 중…</div>}
              <div ref={bottomRef} />
            </div>
            </>}
          </div>
          {unityMode && <UnityPreviewPane running={running} />}
        </div>
      </div>
    </div>
  );
}

/** 개발팀 여부 */
export function isDevAgent(id: string): boolean {
  return DEV_TEAM.some((a) => a.id === id);
}
