import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { downloadBlob } from "../lib/reports";
import { openGoalResult } from "../lib/goal-activity";
import { providerNames as names, AllocationConflict, callEvidenceIssue, changeAllocation, compareCallEvidence, loadAllocation, runTokenUsage, summarizeSimpleRequests, type AllocationSnapshot, type AllocationConfig, type Assignment, type Provider, type Preset, type SimpleProvider } from "../lib/allocation";

const presets: Record<Preset, string> = { quality: "품질 우선", balanced: "균형", speed: "속도 우선" };
const tasks: Record<string, string> = { summarize: "요약", tag: "태그 분류", format: "서식 정리", extract: "항목 추출" };
const routeBlockLabels: Record<string, string> = {
  local_disabled: "로컬 모델 사용이 꺼져 있습니다.",
  local_unavailable: "선택한 로컬 모델의 연결과 준비 상태를 확인하세요.",
  nvidia_unconfigured: "NVIDIA 평가 API 사용 설정과 모델 지정을 확인하세요.",
  nvidia_confirmation: "NVIDIA로 보낼 자료의 평가 사용 확인이 필요합니다.",
  nvidia_sensitive: "전송 자료에서 자격 증명 또는 개인정보가 감지됐습니다.",
  nvidia_unavailable: "NVIDIA 연결과 계정 설정을 확인하세요.",
};


function AllocationDifferences({ saved, draft, roster }: { saved: AllocationConfig; draft: AllocationConfig; roster: AllocationSnapshot["roster"] }) {
  const rows: { label: string; current: string; mine: string }[] = [];
  function compare(label: string, current: string, mine: string) {
    if (current !== mine) rows.push({ label, current, mine });
  }
  compare("자동 배치 프리셋", presets[saved.preset], presets[draft.preset]);
  for (const provider of ["claude", "codex"] as const) {
    for (const tier of Object.keys(presets) as Preset[]) {
      compare(`${names[provider]} · ${presets[tier]} 모델`, saved.models[provider]?.[tier] || "기본값", draft.models[provider]?.[tier] || "기본값");
    }
  }
  const paths: Record<SimpleProvider, string> = { auto: "공통 경로", "local-or-nvidia": "로컬 → NVIDIA", ollama: "로컬 Ollama", nvidia: "NVIDIA", subscription: "구독 모델" };
  for (const id of new Set([...Object.keys(saved.assignments), ...Object.keys(draft.assignments)])) {
    const role = roster.find(agent => agent.id === id)?.name || id;
    const current = saved.assignments[id], mine = draft.assignments[id];
    const values = (a: Assignment | undefined) => a ? [
      names[a.provider], a.model || "기본값", a.effort || "기본값", paths[a.simpleProvider ?? "auto"], a.simpleModel || "기본값",
      a.locked ? "고정" : "자동", a.allowFallback ? "허용" : "해제",
    ] : [];
    const left = values(current), right = values(mine);
    ["제공자", "모델", "추론 수준", "간단한 작업 경로", "간단한 작업 모델", "수동 고정", "대체 실행"].forEach((field, i) => {
      compare(`${role} · ${field}`, left[i] ?? "미배치", right[i] ?? "미배치");
    });
  }
  if (!rows.length) return <p>저장된 배치와 초안의 설정이 같습니다.</p>;
  return <table className="w-full text-left"><caption>최신 저장본과 내 초안의 차이</caption>
    <thead><tr><th scope="col">설정</th><th scope="col">최신 저장본</th><th scope="col">내 초안</th></tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index}><th scope="row">{row.label}</th><td>{row.current}</td><td>{row.mine}</td></tr>)}</tbody>
  </table>;
}

export function SubscriptionAllocation({ onClose, focusAgent }: { onClose: () => void; focusAgent?: string }) {
  const [snapshot, setSnapshot] = useState<AllocationSnapshot | null>(null);
  const [edits, setDraft] = useState<AllocationConfig | null>(null);
  const draft = edits ?? snapshot?.config;
  const dirty = edits !== null;
  const conflict = !!edits && !!snapshot && edits.revision !== snapshot.config.revision;
  const [requestFilter, setRequestFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null);
  const [stale, setStale] = useState(false);
  const [checkedAt, setCheckedAt] = useState(0);
  const refresh = useCallback(async (background = false) => {
    if (background && pending.current) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const next = await loadAllocation(AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]));
      if (controller.signal.aborted) return;
      setSnapshot(next);
      setCheckedAt(Date.now());
      setStale(false);
    } catch {
      if (!controller.signal.aborted) setStale(true);
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, []);
  useEffect(() => {
    void refresh();
    const poll = () => { void refresh(true); };
    const timer = window.setInterval(poll, 10_000);
    window.addEventListener("online", poll);
    return () => { pending.current?.abort(); window.clearInterval(timer); window.removeEventListener("online", poll); };
  }, [refresh]);
  const update = (next: AllocationConfig) => { setDraft(next); setNotice("미리보기 · 아직 실행 배치를 바꾸지 않았습니다."); };
  const edit = (id: string, value: Partial<Assignment>) => {
    if (!draft) return;
    update({ ...draft, assignments: { ...draft.assignments, [id]: { ...draft.assignments[id], ...value } } });
  };
  const action = async (type: "preview" | "apply" | "restore") => {
    if (!draft || busy || conflict) return;
    setBusy(true);
    try {
      const next = await changeAllocation(type, draft);
      if (type === "preview") setDraft(next);
      else {
        pending.current?.abort();
        setSnapshot(previous => previous && ({ ...previous, config: next }));
        setDraft(null);
        await refresh();
      }
      setNotice(type === "preview" ? "배치안을 만들었습니다. 역할별 제공자·모델을 확인하고 적용하세요." : type === "restore" ? "이전 배치를 복원했습니다." : "다음 AI 호출부터 적용됩니다. 이미 실행 중인 호출은 변경하지 않습니다.");
    } catch (error: any) {
      if (error instanceof AllocationConflict) {
        pending.current?.abort();
        setSnapshot(previous => previous && previous.config.revision < error.current.revision ? { ...previous, config: error.current } : previous);
      }
      setNotice(error.message);
    }
    finally { setBusy(false); }
  };
  const visibleRuns = (snapshot?.history || []).filter(run => !requestFilter || run.requestId === requestFilter);
  const selectedReceipt = snapshot?.simpleRequests?.find(row => row.requestId === requestFilter);
  const simpleSummary = useMemo(() => summarizeSimpleRequests(snapshot?.simpleRequests ?? [], snapshot?.history ?? []), [snapshot]);
  const receiptSelect = useRef<HTMLSelectElement>(null);
  const issues = useMemo(() => snapshot?.simpleRequests?.flatMap(row => {
    const reason = callEvidenceIssue(row, snapshot.history.filter(run => run.requestId === row.requestId));
    return reason ? [{ row, reason }] : [];
  }) ?? [], [snapshot]);
  return createPortal(<div className="doc-viewer">
    <div className="doc-window mcp-panel" role="dialog" aria-modal="true" aria-label="모델 자동 배치와 실제 실행">
      <div className="doc-head">
        <div className="head-meta"><div className="head-name">모델 자동 배치 · 실제 실행</div><div className="head-role">로그인 확인과 실행 성공을 따로 표시합니다.</div></div>
        <button className="btn small" data-modal-close onClick={onClose}>닫기</button>
      </div>
      <div className="mcp-body">
        {notice && <p role="status">{notice}</p>}
        {stale && <div role="status">
          {checkedAt ? `모델 배치와 실행 기록을 갱신하지 못했습니다. 마지막 확인 · ${new Date(checkedAt).toLocaleString("ko-KR")}` : "모델 배치와 실행 기록을 불러오지 못했습니다."}
          {" "}<button className="btn small" onClick={() => void refresh()}>기록 다시 확인</button>
        </div>}
        {snapshot && draft && <>
          {conflict && <section aria-label="모델 배치 충돌">
            <p role="status">다른 창에서 배치가 변경됐습니다. 내 초안은 {edits.revision}판 기준이며 최신 저장본은 {snapshot.config.revision}판입니다.</p>
            <AllocationDifferences saved={snapshot.config} draft={edits} roster={snapshot.roster} />
            {" "}<button className="btn small" disabled={busy} onClick={() => { setDraft(null); setNotice(""); }}>초안 버리고 최신 배치 열기</button>
          </section>}
          {issues.length > 0 && <section className="mcp-server" aria-label="감독 확인이 필요한 요청">
            <h3>감독 확인이 필요한 요청 · {issues.length}건</h3>
            {issues.map(({ row, reason }) => <div key={row.requestId} className="mcp-tool">
              <button className="btn small" onClick={() => { setRequestFilter(row.requestId); receiptSelect.current?.focus(); }}>
                {snapshot.roster.find(agent => agent.id === row.agentId)?.name || row.agentId} · {tasks[row.taskKind] || row.taskKind} · {new Date(row.endedAt).toLocaleString("ko-KR")} 호출 내역 보기
              </button><p>{reason}</p>
            </div>)}
          </section>}
          <div className="mcp-server">
            <h3>연결 계정과 최근 실행</h3>
            {(["claude", "codex"] as Provider[]).map(provider => {
              const last = snapshot.history.find(run => run.provider === provider);
              return <p key={provider}><b>{names[provider]}</b> · {snapshot.connections[provider].detail}<br />
                {last ? `최근 실행: ${last.status === "completed" ? "응답 완료" : last.error || "완료되지 않음"} · ${new Date(last.endedAt).toLocaleString("ko-KR")}` : "실제 실행 기록 없음"}</p>;
            })}
            <p>로컬: {snapshot.local.detail}</p>
          </div>
          <div className="mcp-server">
            <h3>1. 필요에 맞는 모델 지정</h3>
            <p>계정에서 사용할 모델 ID를 용도별로 입력하세요. 빈칸은 공통 설정 또는 CLI 기본 모델을 사용합니다. 모델 접근 권한은 실제 실행으로 확인합니다.</p>
            {(["claude", "codex"] as Provider[]).map(provider => <fieldset key={provider} disabled={busy}>
              <legend>{names[provider]}</legend>
              {(Object.keys(presets) as Preset[]).map(tier => <label className="agent-model-row" key={tier}>
                <span className="agent-model-name">{presets[tier]}</span>
                <input className="model-select mini" aria-label={`${names[provider]} ${presets[tier]} 모델`} placeholder="공통/CLI 기본값" value={draft.models[provider]?.[tier] || ""}
                  onChange={e => update({ ...draft, models: { ...draft.models, [provider]: { ...draft.models[provider], [tier]: e.target.value } } })} />
              </label>)}
            </fieldset>)}
          </div>
          <div className="mcp-server">
            <h3>2. 자동 배치안 확인</h3>
            <select className="model-select" aria-label="자동 배치 프리셋" value={draft.preset} disabled={busy} onChange={e => update({ ...draft, preset: e.target.value as Preset })}>
              {(Object.keys(presets) as Preset[]).map(key => <option value={key} key={key}>{presets[key]}</option>)}
            </select>{" "}
            {focusAgent && !draft.assignments[focusAgent] && <p>이 역할에 저장된 배치가 없습니다. 미리보기를 열면 해당 역할의 간단한 작업 모델을 선택할 수 있습니다.</p>}
            <button className="btn small" autoFocus={!!focusAgent && !draft.assignments[focusAgent]} disabled={busy || conflict} onClick={() => void action("preview")}>자동 배치 미리보기</button>
            {edits && !conflict && <details>
              <summary>적용 전 변경 항목 보기</summary>
              <AllocationDifferences saved={snapshot.config} draft={edits} roster={snapshot.roster} />
            </details>}
            <p>Codex가 기획·검토하고 Claude가 구현 변경안을 작성하는 작업은 목표 작업판에서 진행합니다. 적용 범위와 검증 방법을 목표별로 지정할 수 있습니다.</p>
            <button className="btn small" disabled={busy || dirty} onClick={() => {
              onClose();
              window.dispatchEvent(new Event("ve:open-goal-board"));
            }}>목표 작업판에서 구현 역할 설정</button>
            {dirty && <small>작업판으로 이동하려면 아래에서 배치를 적용하거나 초안을 취소하세요.</small>}
            <p>균형 배치는 총괄·검토에 품질 모델을 배정합니다. 수동 고정한 역할은 재배치해도 유지됩니다. 자동 배정한 구현 요청은 Codex가 기획·검토하고 Claude가 구현하는 목표 초안으로 열립니다.</p>
            {snapshot.roster.map(agent => {
              const assignment = draft.assignments[agent.id];
              if (!assignment) return null;
              const change = draft.changes?.find(item => item.id === agent.id);
              const recent = snapshot.history.filter(run => run.agentId === agent.id && run.provider === assignment.simpleProvider).slice(0, 5);
              return <fieldset className="mcp-server" key={agent.id} disabled={busy}>
                <legend>{agent.name} {change?.changed ? "· 변경 예정" : ""}</legend>
                <label className="agent-model-row">
                  <span>요약·분류 등 간단한 작업</span>
                  <select className="model-select" autoFocus={agent.id === focusAgent} aria-label={`${agent.name} 간단한 작업 모델 경로`} value={assignment.simpleProvider || "auto"}
                    onChange={e => edit(agent.id, { simpleProvider: e.target.value as SimpleProvider, simpleModel: "" })}>
                    <option value="auto">간단한 작업의 공통 경로 따르기</option><option value="local-or-nvidia">로컬 → 허용된 NVIDIA · 구독 호출 없음</option><option value="ollama">로컬 Ollama</option>
                    <option value="nvidia">NVIDIA · 공개 자료 평가</option><option value="subscription">구독 모델 사용</option>
                  </select>
                </label>
                {(assignment.simpleProvider === "nvidia" || assignment.simpleProvider === "ollama") && <label className="agent-model-row">
                  <span>간단한 작업 모델 ID</span>
                  <input aria-label={`${agent.name} 간단한 작업 모델 ID`} className="model-select mini" value={assignment.simpleModel || ""} placeholder="이 제공자의 기본 모델"
                    onChange={e => edit(agent.id, { simpleModel: e.target.value })} />
                </label>}
                {(assignment.simpleProvider === "nvidia" || assignment.simpleProvider === "ollama") && <details>
                  <summary>이 담당자와 제공자의 최근 모델 실행 보기</summary>
                  {!recent.length ? <p>보관된 최근 80건에 이 조합의 호출 기록이 없습니다.</p> :
                    <table><caption>최근 호출 최대 5건</caption>
                      <thead><tr><th>요청 모델</th><th>응답에서 확인된 모델</th><th>결과</th><th>소요 시간</th><th>배치 초안</th></tr></thead>
                      <tbody>{recent.map((run, index) => {
                        const id = run.provider === "nvidia" ? run.requestedModel?.replace(/^nvidia\//, "") : run.requestedModel;
                        const elapsed = run.endedAt - run.startedAt;
                        return <tr key={index}><td>{id || "미기록"}</td><td>{run.actualModel || "미보고"}</td>
                          <td>{run.status === "completed" ? "응답 완료" : run.status === "failed" ? "실패" : run.status === "degraded" ? "제안만 생성" : "미확인"}</td>
                          <td>{Number.isFinite(elapsed) && elapsed >= 0 ? (elapsed / 1000).toLocaleString("ko-KR") + "초" : "미확인"}</td>
                          <td>{id && run.status === "completed" && <button type="button" className="btn tiny"
                            onClick={() => edit(agent.id, { simpleModel: id })}>요청 모델 사용</button>}</td>
                        </tr>;
                      })}</tbody>
                    </table>}
                </details>}
                <select className="model-select" aria-label={`${agent.name} 제공자`} value={assignment.provider} onChange={e => edit(agent.id, { provider: e.target.value as Provider, model: "", effort: "", locked: true })}>
                  <option value="claude">Claude</option><option value="codex">Codex</option>
                </select>{" "}
                <input className="model-select" aria-label={`${agent.name} 모델`} value={assignment.model} placeholder="CLI 기본값" onChange={e => edit(agent.id, { model: e.target.value, locked: true })} />{" "}
                {assignment.provider === "codex" && <select className="model-select" aria-label={`${agent.name} 추론 수준`} value={assignment.effort} onChange={e => edit(agent.id, { effort: e.target.value, locked: true })}>
                  <option value="">기본 추론</option><option value="low">낮음</option><option value="medium">중간</option><option value="high">높음</option>
                </select>}
                <p><label><input type="checkbox" checked={assignment.locked} onChange={e => edit(agent.id, { locked: e.target.checked })} />수동 고정</label>{" "}
                  <label><input type="checkbox" checked={assignment.allowFallback} onChange={e => edit(agent.id, { allowFallback: e.target.checked })} />대체 실행 허용</label></p>
                <small>{change?.reason || (assignment.locked ? "수동 고정 배치" : "저장된 자동 배치")} · {snapshot.connections[assignment.provider].subscription ? "로그인 확인 · 실제 응답은 실행 기록에서 확인" : "로그인 필요"}</small>
              </fieldset>;
            })}
            <p><button className="btn small primary" disabled={busy || !dirty || conflict} onClick={() => void action("apply")}>배치 적용</button>{" "}
              <button className="btn small" disabled={busy || !dirty} onClick={() => { setDraft(null); setNotice(""); }}>초안 취소</button>{" "}
              <button className="btn small" disabled={busy || conflict || !snapshot.config.previous} onClick={() => void action("restore")}>이전 배치 복원</button></p>
          </div>
          <div className="mcp-server">
            <h3>3. 간단한 작업의 구독 사용 확인</h3>
            <p>최근 종료된 요청 80건까지 표시합니다. 모델 실행 시도에는 실패도 포함됩니다.</p>
            {!!snapshot.simpleRequests?.length && <table><caption>간단한 요청 {snapshot.simpleRequests.length}건의 호출 기록 대조</caption>
              <thead><tr><th>구독 0회로 완료</th><th>구독 시도 확인</th><th>구독 없이 중단·실패</th><th>기록 누락·불일치</th></tr></thead>
              <tbody><tr><td>{simpleSummary.zero}건</td><td>{simpleSummary.subscribed}건</td>
                <td>{simpleSummary.stopped}건</td><td>{simpleSummary.incomplete}건</td></tr></tbody>
            </table>}
            <select ref={receiptSelect} className="model-select" aria-label="간단한 작업 호출 집계" value={requestFilter}
              onChange={event => setRequestFilter(event.target.value)}>
              <option value="">전체 실행 기록</option>
              {requestFilter && !snapshot.simpleRequests?.some(row => row.requestId === requestFilter) && <option value={requestFilter}>선택한 호출 기록</option>}
              {snapshot.simpleRequests?.map(row => <option key={row.requestId} value={row.requestId}>
                {new Date(row.endedAt).toLocaleString("ko-KR")} · {snapshot.roster.find(agent => agent.id === row.agentId)?.name || row.agentId} · {tasks[row.taskKind] || row.taskKind} · {row.lineCheck && row.lineCheck.expected !== row.lineCheck.actual ? "형식 확인 필요" : row.status === "completed" ? "완료" : row.status === "paused" ? "모델 연결 대기" : row.status === "failed" ? "실패" : "종료 상태 미확인"} · 모델 시도 {row.calls}회 / 구독 {row.subscriptionCalls}회{row.failedCalls !== undefined && ` / 실패 ${row.failedCalls}회`}
              </option>)}
            </select>
            <h3>개별 모델 실행 기록 · 최근 80건</h3>
            <p>요청한 모델과 응답에서 확인된 모델을 구분합니다. Codex SDK가 모델 ID를 제공하지 않으면 ‘확인 불가’로 표시합니다.</p>
            {!snapshot.history.length && <p>아직 실행 기록이 없습니다. 배치를 적용한 후 작업을 실행하세요.</p>}
            {requestFilter && <div><button className="btn tiny" onClick={() => setRequestFilter("")}>전체 기록 보기</button>
              <button type="button" className="btn tiny" onClick={() => {
                const report = {
                  requestId: requestFilter,
                  checkedAt: checkedAt ? new Date(checkedAt).toISOString() : null,
                  comparison: compareCallEvidence(selectedReceipt, visibleRuns),
                  receipt: selectedReceipt ? {
                    agentId: selectedReceipt.agentId, taskKind: selectedReceipt.taskKind, status: selectedReceipt.status, ...(selectedReceipt.lineCheck && {lineCheck:selectedReceipt.lineCheck}),
                    blockedSubscriptionAttempts: selectedReceipt.blockedSubscriptionAttempts ?? null, subscriptionAllowed: selectedReceipt.subscriptionAllowed ?? null, routeBlocks: selectedReceipt.routeBlocks ?? null,
                    calls: selectedReceipt.calls, subscriptionCalls: selectedReceipt.subscriptionCalls, failedCalls: selectedReceipt.failedCalls ?? null, endedAt: selectedReceipt.endedAt,
                  } : null,
                  observedCalls: visibleRuns.map(({ callNumber, agentId, provider, requestedModel, actualModel, status, startedAt, endedAt }) =>
                    ({ callNumber, agentId, provider, requestedModel, actualModel, status, startedAt, endedAt })),
                };
                downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }), `모델-호출-대조-${requestFilter}.json`);
              }}>선택한 요청 대조 결과 저장 (.json)</button>
              <p role="status">{compareCallEvidence(selectedReceipt, visibleRuns)}</p>
              {!!selectedReceipt?.routeBlocks?.length && <div><b>요청 당시 모델 연결 대기 사유</b><ul>
                {selectedReceipt.routeBlocks.map(code => <li key={code}>{routeBlockLabels[code] ?? "연결 설정을 확인하세요."}</li>)}
              </ul></div>}
              {selectedReceipt && <p>실행 전 구독 차단 · {selectedReceipt.blockedSubscriptionAttempts === undefined ? "미기록" : selectedReceipt.blockedSubscriptionAttempts + "회"} (실제 호출 횟수에서 제외)</p>}
              {selectedReceipt && <p>요청 당시 구독 사용 · {selectedReceipt.subscriptionAllowed === undefined ? "미기록" : selectedReceipt.subscriptionAllowed ? "허용" : "허용 안 함"}</p>}
            </div>}
            {visibleRuns.map((run, index) => <div className="mcp-tool" key={`${run.startedAt}-${index}`}>
              <b>{snapshot.roster.find(a => a.id === run.agentId)?.name || run.agentId} · {names[run.provider]} · {run.status === "completed" ? "응답 완료" : run.status === "degraded" ? "구현 미완료 · 제안만 생성" : run.status === "failed" ? "실패" : "호출 상태 미확인"}</b>
              {run.requestId && !requestFilter && <button className="btn tiny" onClick={() => setRequestFilter(run.requestId!)}>같은 요청의 호출 보기</button>}
              {run.goalRef && <button type="button" className="btn tiny" disabled={busy || dirty}
                onClick={() => { onClose(); openGoalResult(run.goalRef!.project, run.goalRef!.id); }}>이 호출의 목표 열기</button>}
              {run.callNumber && <small> 요청 내 호출 순서 {run.callNumber}</small>}
              <p>지정: {run.requestedModel || "CLI 기본값"} → 실제: {run.actualModel || "확인 불가"}{run.effort ? ` · 추론 ${run.effort}` : ""}</p>
              <p>이 호출의 토큰 · {runTokenUsage(run.usage)}</p>
              <small>{new Date(run.startedAt).toLocaleString("ko-KR")} · {Math.round((run.endedAt - run.startedAt) / 1000)}초 · {run.permission === "workspace-write" ? "파일 구현" : run.permission === "text-only" ? "텍스트만" : "읽기 전용"}{run.fallback ? " · 대체 실행" : ""} · {run.reason}{run.error ? ` · ${run.error}` : ""}</small>
            </div>)}
          </div>
        </>}
      </div>
    </div>
  </div>, document.body);
}
