import { useEffect, useRef, useState } from "react";
import type { GoalRecord } from "../../server/goal-store.mjs";

export function GoalReviewPanel({ goal, onChange }: { goal: GoalRecord; onChange: () => Promise<void> }) {
  const [revision, setRevision] = useState("");
  const [visual, setVisual] = useState<{ id: string; base64: string; capturedAt: number; workspaceRevision: string } | null>(null);
  const [notes, setNotes] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [played, setPlayed] = useState(false);
  const [visualConfirmed, setVisualConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current++; setRevision(""); setVisual(null); setConfirmed(false); setPlayed(false); setVisualConfirmed(false); setError(""); setBusy(false);
    return () => { epoch.current++; };
  }, [goal.project, goal.id, goal.revision]);
  const request = async (body?: Record<string, unknown>) => {
    const at = epoch.current;
    if (busy) return;
    setBusy(true); setError("");
    if (body?.action === "read-visual") { setVisual(null); setVisualConfirmed(false); }
    try {
      const url = `/api/goals?project=${encodeURIComponent(goal.project)}`;
      const response = await fetch(body ? url : `${url}&id=${goal.id}&snapshot=1`, body ? { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: goal.id, expectedRevision: goal.revision, ...body }) } : undefined);
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "사용자 검토 요청 실패");
      if (at !== epoch.current) return;
      if (result.snapshot) { setRevision(result.snapshot.revision); setConfirmed(false); setPlayed(false); setVisualConfirmed(false); }
      if (result.visual) { setVisual(result.visual); setVisualConfirmed(false); }
      if (result.goal) await onChange();
    } catch (err) { if (at === epoch.current) setError(err instanceof Error ? err.message : "검토 요청 실패"); }
    finally { if (at === epoch.current) setBusy(false); }
  };
  const waiting = goal.status === "needs_review";
  if (!waiting && !goal.visualEvidence?.length && !goal.userReviews?.length) return null;
  const attempt = goal.attempts.at(-1);
  const proof = attempt && goal.evidence.find(item => item.id === attempt.evidenceIds.at(-1)
    && item.attemptId === attempt.id && item.taskId === attempt.taskId && item.accepted && item.status === "passed");
  const currentArtifacts = new Set(goal.artifacts.filter(item => item.kind === "unity_capture"
    && item.taskId === attempt?.taskId && item.attemptId === attempt?.id).map(item => item.id));
  const currentCaptures = new Set(goal.visualEvidence?.filter(item => proof && currentArtifacts.has(item.artifactId)
    && item.workspaceRevision === proof.revision && item.capturedAt >= proof.finishedAt).map(item => item.id));
  const canConfirmVisual = !!visual && currentCaptures.has(visual.id) && visual.workspaceRevision === revision;
  return <section className="knowledge-form">
    <h4>실행 화면 · 사용자 최종 확인</h4>
    {error && <p role="alert" className="ds-err">{error}</p>}
    {waiting && <>
      <p>테스트 통과와 실제 화면·조작감 확인은 별도입니다. 완료 조건을 직접 확인하고 승인하거나 수정할 내용을 남겨 주세요.</p>
      <button className="btn" disabled={busy} onClick={() => void request()}>검토할 현재 파일 버전 확인</button>
      {revision && <p>확인한 파일 버전: {revision.slice(0, 16)}</p>}
      <button className="btn" disabled={busy} onClick={() => void request({ action: "capture-visual" })}>Unity 실행 화면 캡처</button>
      <p className="dim">대상 Unity Editor에서 게임을 실행하고 일시정지를 해제하세요. Game View를 촬영하며 게임 폴더의 Temp/VisionEngineCaptures에 임시 이미지, 앱에 검토 증거를 저장합니다. AI 사용은 없습니다.</p>
    </>}
    {goal.visualEvidence?.map(item => <button className="btn small" disabled={busy} key={item.id} onClick={() => void request({ action: "read-visual", visualEvidenceId: item.id })}>{waiting ? currentCaptures.has(item.id) ? "이번 검토 화면 열기" : "참고용 화면 열기" : "실행 화면 열기"} · {new Date(item.capturedAt).toLocaleString()}</button>)}
    {visual && <><img width="100%" src={`data:image/png;base64,${visual.base64}`} alt="Unity에서 수집한 실행 화면 증거" /><p>화면 파일 버전 {visual.workspaceRevision.slice(0, 16)} · 자동 품질 판정 아님</p></>}
    {waiting && <>
      <label>확인 결과·수정할 내용<textarea className="onb-key" rows={3} value={notes} onChange={event => setNotes(event.target.value)} /></label>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />목표의 모든 완료 조건과 테스트 결과를 확인했습니다.</label>
      {goal.plan.requiresHumanReview && <label><input type="checkbox" checked={played} onChange={event => setPlayed(event.target.checked)} />직접 실행·조작하여 필요한 재미·조작감 조건을 확인했습니다.</label>}
      {goal.plan.requiresVisualEvidence && <label><input type="checkbox" disabled={!canConfirmVisual} checked={canConfirmVisual && visualConfirmed} onChange={event => setVisualConfirmed(event.target.checked)} />위 실행 화면을 열어 시각적 완료 조건을 확인했습니다.</label>}
      <div className="onb-ready-actions">
        <button className="btn primary" disabled={busy || !revision || !notes.trim() || !confirmed || goal.plan.requiresHumanReview && !played || goal.plan.requiresVisualEvidence && (!canConfirmVisual || !visualConfirmed)} onClick={() => void request({ action: "review-result", decision: "accept", workspaceRevision: revision, notes, confirmed, played, visualConfirmed, visualEvidenceId: visual?.id })}>확인한 결과 최종 승인</button>
        <button className="btn" disabled={busy || !revision || !notes.trim()} onClick={() => void request({ action: "review-result", decision: "request_changes", workspaceRevision: revision, notes })}>수정 요청 · 재실행 전 재승인</button>
      </div>
    </>}
    {goal.userReviews?.map((review, index) => <p key={index}>{new Date(review.at).toLocaleString()} · {review.decision === "accept" ? "사용자 승인" : "사용자 수정 요청"}: {review.notes}</p>)}
  </section>;
}
