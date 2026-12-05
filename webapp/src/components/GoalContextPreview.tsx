import { useEffect, useRef, useState } from "react";
import { downloadBlob } from "../lib/reports";
import type { GoalRecord } from "../../server/goal-store.mjs";

type FailureHistory = {
  failedAttemptId: string; latestAttemptId: string; latestAttemptStatus: GoalRecord["attempts"][number]["status"];
  recordedHostTest: { runId: string; status: "passed" | "failed" | "not_run"; accepted: boolean; revision: string } | null;
};
const attemptLabels = { implementing: "구현 중", verifying: "검증 중", passed: "통과", failed: "실패", interrupted: "중단" };
type Preview = { packet: Record<string, unknown> & { failureHistory?: FailureHistory }; previewHash: string; text: string; packetTokens: number; budgetTokens: number; sourceTokens: number;
  remainingTasks?: Pick<GoalRecord["tasks"][number], "id" | "title" | "status">[]; warnings: string[]; omitted: string[]; omittedSources?: { id: string; messageId: string; line: number }[]; estimateNotice: string; notePath: string | null };

export function GoalContextPreview({ goal }: { goal: GoalRecord }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current++; setPreview(null); setConsent(false); setMessage(""); setError(""); setBusy(false);
    return () => { epoch.current++; };
  }, [goal.project, goal.id, goal.revision]);
  const act = async (action: "context-preview" | "context-export") => {
    if (busy) return;
    const at = epoch.current;
    setBusy(true); setMessage(""); setError("");
    if (action === "context-preview") { setPreview(null); setConsent(false); }
    try {
      const response = await fetch(`/api/goals?project=${encodeURIComponent(goal.project)}`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: goal.id, previewHash: preview?.previewHash, consent }) });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "컨텍스트 요청 실패");
      if (at !== epoch.current) return;
      if (result.context) setPreview(result.context);
      if (result.message) { setMessage(result.message); setConsent(false); }
    } catch (err) { if (at === epoch.current) setError(err instanceof Error ? err.message : "컨텍스트 요청 실패"); }
    finally { if (at === epoch.current) setBusy(false); }
  };
  return <details><summary>🧠 전송할 컨텍스트 · Obsidian 선택 저장</summary>
    <p>목표·완료 조건·현재 작업·직전 실패와 승인한 인수인계만 묶습니다. 예산은 지식 학습 → 컨텍스트 설정을 사용합니다. 코드·검증 증거는 실행 시 별도로 전달됩니다.</p>
    <button className="btn" disabled={busy} onClick={() => void act("context-preview")}>컨텍스트 미리보기 · AI 사용 없음</button>
    {error && <p className="ds-err" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {preview && <>
      <p>전송용 목표 메모 약 {preview.packetTokens}/{preview.budgetTokens}토큰{preview.sourceTokens > 0 ? ` · 가져온 대화 전체 약 ${preview.sourceTokens}토큰` : ""}</p>
      <p className="dim">{preview.estimateNotice}</p>
      {preview.warnings.map(warning => <p key={warning} role="status">⚠ {warning}</p>)}
      <p>{preview.omitted.length ? `예산 때문에 생략한 참고 항목: ${preview.omitted.join(", ")}. 원문에서 확인하세요.` : "선택한 항목 중 예산으로 생략한 내용 없음"}</p>
      {!!preview.omittedSources?.length && <details><summary>생략한 항목의 원문 위치 보기</summary>
        <ul>{preview.omittedSources.map(item => <li key={item.id}>{item.id} · {item.messageId} · {item.line}줄</li>)}</ul>
      </details>}
      {!!preview.remainingTasks?.length && <details><summary>Obsidian에 기록할 남은 작업 {preview.remainingTasks.length}개</summary>
        <ol>{preview.remainingTasks.map(item => <li key={item.id}>{item.status === "running" ? "진행 중" : "대기"} · {item.title}</li>)}</ol>
      </details>}
      {preview.packet.failureHistory && <details><summary>이전 오류 이후 같은 작업의 재시도 기록</summary>
        <p>이전 오류 · {String(preview.packet.previousFailure)}</p>
        <p>최신 시도 · {attemptLabels[preview.packet.failureHistory.latestAttemptStatus]} · {preview.packet.failureHistory.latestAttemptId}</p>
        {preview.packet.failureHistory.recordedHostTest
          ? <p>당시 호스트 테스트 · {{ passed: "통과", failed: "실패", not_run: "미실행" }[preview.packet.failureHistory.recordedHostTest.status]}
              {" · "}{preview.packet.failureHistory.recordedHostTest.accepted ? "검증 결과 수용" : "검증 결과 미수용"} · {preview.packet.failureHistory.recordedHostTest.runId}</p>
          : <p>최신 시도의 파일 버전에 연결된 호스트 테스트 기록이 없습니다.</p>}
      </details>}
      <pre className="ds-result">{preview.text}</pre>
      <button className="btn" onClick={() => downloadBlob(
        new Blob([JSON.stringify(preview.packet)], { type: "application/json;charset=utf-8" }),
        goal.id + "-context-r" + goal.revision + ".json",
      )}>다른 AI에 전달할 압축 메모 내려받기 (.json)</button>
      {preview.notePath ? <>
        <p>새 노트 경로: {preview.notePath}</p>
        <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />위 내용을 이 Obsidian 볼트에 저장합니다. 동기화 중인 볼트라면 연결한 서비스에도 동기화될 수 있습니다.</label>
        <button className="btn" disabled={busy || !consent} onClick={() => void act("context-export")}>Obsidian에 새 노트 저장</button>
      </> : <p>Obsidian 볼트를 찾지 못했습니다. Obsidian에서 사용할 볼트를 열거나 VE_VAULT_DIR를 설정하세요.</p>}
    </>}
  </details>;
}
