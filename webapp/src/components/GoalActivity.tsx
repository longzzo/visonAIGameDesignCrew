import { useEffect, useRef, useState } from "react";
import { useVE } from "../store";
import { goalStatusLabels, type GoalSummary } from "../../server/goal-report.mjs";
import { goalTransitions, openGoalResult } from "../lib/goal-activity";
import { notify } from "../lib/notify";

/** 작업판을 닫아도 관찰을 유지한다. 조회는 작업 실행·재개를 수행하지 않는다. */
export function GoalActivity() {
  const project = useVE(state => state.activeProject);
  const previous = useRef(new Map<string, GoalSummary>());
  const watched = useRef(new Set<string>());
  const [notices, setNotices] = useState<GoalSummary[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!project) return;
    watched.current.add(project);
    const controller = new AbortController();
    let loading = false;
    const poll = async () => {
      if (loading) return;
      loading = true;
      let failed = false;
      try {
        const known = new Set(useVE.getState().projects.map(item => item.id));
        for (const id of [...watched.current]) {
          if (id !== project && !known.has(id)) { watched.current.delete(id); continue; }
          try {
            const response = await fetch(`/api/goals?project=${encodeURIComponent(id)}&summary=1`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
            const data = await response.json();
            if (!response.ok || !data.ok || !Array.isArray(data.goals)) throw new Error("상태 조회 실패");
            if (controller.signal.aborted) return;
            const goals = data.goals as GoalSummary[];
            const changes = goalTransitions(previous.current, goals);
            for (const item of changes) {
              setNotices(current => [item, ...current.filter(value => value.project !== item.project || value.id !== item.id)].slice(0, 3));
              void notify(`목표 ${goalStatusLabels[item.status]} · ${item.title}`, item.stopReason || "결과를 눌러 변경 파일·테스트·보고서를 확인하세요.",
                { tag: `goal-${item.project}-${item.id}`, onClick: () => openGoalResult(item.project, item.id) });
            }
            if (id !== project && !goals.some(goal => goal.status === "running")) watched.current.delete(id);
          } catch { if (!controller.signal.aborted) failed = true; }
        }
        if (!controller.signal.aborted) setError(failed ? "일부 목표 상태를 확인하지 못했습니다. 완료 여부는 목표 작업판에서 다시 확인하세요." : "");
      } finally { loading = false; }
    };
    void poll(); const timer = setInterval(() => void poll(), 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [project]);
  return <>
    {error && <div className="app-banner warn" role="status">{error}</div>}
    {notices.map(item => <div className="app-banner" role="status" key={`${item.project}/${item.id}`}>
      <b>{goalStatusLabels[item.status]} · {item.title}</b>{" "}<span>{item.stopReason || `변경 파일 ${item.changedFiles}개 · 검증 증거 ${item.evidence}건`}</span>{" "}
      <button className="btn small" onClick={() => openGoalResult(item.project, item.id)}>해당 목표 결과 열기</button>{" "}
      <button className="btn tiny" aria-label={`${item.title} 결과 알림 닫기`} onClick={() => setNotices(current => current.filter(value => value !== item))}>닫기</button>
    </div>)}
  </>;
}
