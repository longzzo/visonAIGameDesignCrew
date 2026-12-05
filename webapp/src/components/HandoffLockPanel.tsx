import { useEffect, useRef, useState } from "react";
import type { HandoffLock } from "../../server/handoff-store.mjs";

export function HandoffLockPanel({ project, disabled, onBusy }: { project: string; disabled: boolean; onBusy: (value: boolean) => void }) {
  const [lock, setLock] = useState<HandoffLock | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const action = async (recover = false) => {
    if (disabled || busy) return;
    setBusy(true); onBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(`/api/handoffs?project=${encodeURIComponent(project)}`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: recover ? "recover-store-lock" : "inspect-store-lock", expectedHash: lock?.hash, confirmed }) });
      const value = await response.json();
      if (!response.ok || !value.ok) throw new Error(value.error || "저장 잠금 확인 실패");
      if (!alive.current) return;
      setLock(value.lock || null); setConfirmed(false); setMessage(value.message || "");
    } catch (error) { if (alive.current) { setLock(null); setConfirmed(false); setError(error instanceof Error ? error.message : "저장 잠금 처리 실패"); } }
    finally { if (alive.current) { setBusy(false); onBusy(false); } }
  };
  return <details><summary>저장이 막혔나요? · 인수인계 저장 잠금 확인</summary>
    <p>비정상 종료로 남은 저장 잠금을 확인합니다. 서버 프로세스가 종료된 경우에만 복구하며, AI 분석 상태 복구·재실행은 별도입니다.</p>
    {error && <p role="alert" className="ds-err">{error}</p>}{message && <p role="status">{message}</p>}
    <button className="btn" disabled={disabled || busy} onClick={() => void action()}>현재 저장 잠금 확인</button>
    {lock && <>
      {!lock.locked && !lock.recovering && <p>저장 잠금이 없습니다.</p>}
      {lock.recovering && <p>복구 작업의 잠금이 남아 있습니다. 진행 중이거나 중단됐을 수 있어 자동 해제하지 않습니다. 앱 실행 상태와 로그 확인이 필요합니다.</p>}
      {lock.locked && <p>소유 서버 PID: {lock.pid || "확인 불가"} · {lock.ownerKnown ? lock.alive ? "프로세스 실행 중 또는 종료 확인 불가" : "프로세스 종료 확인" : "소유 정보 손상·미확인"}</p>}
      {lock.canRecover && <>
        <label><input type="checkbox" disabled={disabled || busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />종료된 서버의 저장 잠금을 복구합니다. 원문·초안은 유지하고 AI를 자동 재실행하지 않습니다.</label>
        <button className="btn" disabled={disabled || busy || !confirmed} onClick={() => void action(true)}>확인한 저장 잠금 복구</button>
      </>}
    </>}
  </details>;
}
