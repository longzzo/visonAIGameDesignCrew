import { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { uiAlert, uiConfirm, uiPrompt } from "../lib/dialog";
import { estimateCost, fmtUsd, loadGuard, priceFor, saveGuard, type CostGuard } from "../lib/cost";
import { listProjects } from "../lib/gdd";
import { gateway } from "../lib/gateway";
import { isRejection } from "../lib/kit";
import { useVE } from "../store";
import { LazyDevTaskPanel } from "./LazyDevTaskPanel";
import { AcceptanceLedger } from "./AcceptanceLedger";
import { McpPanel } from "./McpPanel";

/** 사용량·비용 패널 — 토큰/호출/추정 비용 + 비용 가드(10분 호출 한도) 설정 */
function UsagePanel({ onClose }: { onClose: () => void }) {
  const { usage, usageHistory, modelName } = useVE();
  const [guard, setGuard] = useState<CostGuard>(loadGuard());
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 2000);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      clearInterval(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const price = priceFor(modelName);
  const cost = estimateCost(modelName, usage.input, usage.output);
  const win = gateway.callsIn10Min();
  const applyGuard = (g: CostGuard) => {
    setGuard(g);
    saveGuard(g);
  };

  return (
    <div className="doc-viewer" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="doc-window usage-window">
        <div className="doc-head">
          <b>🪙 사용량 · 비용</b>
          <span className="dim" style={{ flex: 1, fontSize: 11.5 }}>
            세션·오늘·이번 주·전체 기록 · 단가는 추정치 — 실제 청구는 제공자 대시보드가 정답입니다
          </span>
          <button className="btn small" onClick={onClose} title="닫기 (Esc)">
            ✕
          </button>
        </div>
        <div className="usage-body">
          <div className="usage-grid">
            <div className="usage-stat">
              <span className="dim">호출</span>
              <b>{usage.calls.toLocaleString()}회</b>
            </div>
            <div className="usage-stat">
              <span className="dim">입력 토큰</span>
              <b>
                {usage.input.toLocaleString()}
                {usage.estimated ? "≈" : ""}
              </b>
            </div>
            <div className="usage-stat">
              <span className="dim">출력 토큰</span>
              <b>
                {usage.output.toLocaleString()}
                {usage.estimated ? "≈" : ""}
              </b>
            </div>
            <div className="usage-stat">
              <span className="dim">추정 비용</span>
              <b>{fmtUsd(cost)}</b>
            </div>
          </div>
          <div className="usage-price dim">
            영속 기록 — 오늘 {usageHistory.today.calls.toLocaleString()}회 · 이번 주 {usageHistory.week.calls.toLocaleString()}회 · 전체{" "}
            {usageHistory.all.calls.toLocaleString()}회 / {usageHistory.all.output.toLocaleString()} 출력 토큰
          </div>
          <div className="usage-price dim">
            현재 모델 <b>{modelName}</b> → {price.label} (입력 ${price.inPrice}/1M · 출력 ${price.outPrice}/1M)
            {price.note ? ` — ${price.note}` : ""}
          </div>

          <div className="usage-guard">
            <div className="usage-guard-head">
              <b>🛑 비용 가드</b>
              <span className="dim">에이전트가 같은 작업을 무한 반복해도 지갑이 터지지 않게, 10분당 호출 수를 제한합니다</span>
            </div>
            <div className="usage-guard-row">
              <label>
                <input
                  type="checkbox"
                  checked={guard.enabled}
                  onChange={(e) => applyGuard({ ...guard, enabled: e.target.checked })}
                />
                가드 켜기
              </label>
              <label>
                10분당 최대{" "}
                <input
                  type="number"
                  min={10}
                  max={500}
                  value={guard.maxPer10Min}
                  onChange={(e) => applyGuard({ ...guard, maxPer10Min: Math.max(10, Number(e.target.value) || 60) })}
                  style={{ width: 64 }}
                />{" "}
                회
              </label>
              <span className={`usage-win ${win >= guard.maxPer10Min * 0.8 ? "warn" : ""}`}>
                최근 10분: <b>{win}</b>/{guard.maxPer10Min}회
              </span>
            </div>
            <div className="dim usage-guard-note">
              한도를 넘으면 새 호출을 차단하고 진행 중 회의를 자동 중단합니다. 참고: 개발팀 직접 작업(dev-task)은 단계
              상한(8스텝)으로 별도 보호됩니다.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function TopBar({onLedger}:{onLedger:()=>void}) {
  const menu=useRef<HTMLDialogElement>(null);
  const [query,setQuery]=useState("");
  const [width,setWidth]=useState(()=>window.innerWidth);
  const compact=width<1350;
  useEffect(()=>{
    const resize=()=>setWidth(window.innerWidth);
    window.addEventListener("resize",resize);
    return ()=>window.removeEventListener("resize",resize);
  },[]);
  const reports=()=>useVE.getState().openDocViewer("reports");
  const [acceptanceOpen, setAcceptanceOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [goalOpen, setGoalOpen] = useState(false);
  const [goalTarget, setGoalTarget] = useState<string | undefined>();
  const [goalRequest, setGoalRequest] = useState(0);
  useEffect(() => {
    let mounted = true;
    let latestRequest = 0;
    const open = (event: Event) => {
      const target = (event as CustomEvent).detail;
      if (!target || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(target.project) || !/^goal-[a-z0-9-]+$/.test(target.id)) return;
      const request = ++latestRequest;
      void (async () => {
        const store = useVE.getState();
        const projects = store.projects.some(project => project.id === target.project) ? store.projects : await listProjects();
        if (!mounted || request !== latestRequest) return;
        if (!projects.some(project => project.id === target.project)) { await uiAlert("결과 열기 실패", "해당 프로젝트가 목록에 없습니다. 삭제 또는 복원 여부를 확인하세요."); return; }
        await store.setActiveProject(target.project);
        if (mounted && request === latestRequest && useVE.getState().activeProject === target.project) { setGoalTarget(target.id); setGoalRequest(value => value + 1); setGoalOpen(true); }
      })().catch(() => void uiAlert("결과 열기 실패", "프로젝트를 열지 못했습니다. 프로젝트 목록을 다시 확인하세요."));
    };
    const openMcp = () => setMcpOpen(true);
    const openBoard = () => { setGoalTarget(undefined); setGoalOpen(true); };
    window.addEventListener("ve:open-goal-board", openBoard);
    window.addEventListener("ve:open-goal", open);
    window.addEventListener("ve:open-mcp", openMcp);
    return () => {
      mounted = false;
      window.removeEventListener("ve:open-goal-board", openBoard);
      window.removeEventListener("ve:open-goal", open);
      window.removeEventListener("ve:open-mcp", openMcp);
    };
  }, []);
  const {
    projects,
    activeProject,
    setActiveProject,
    createProjectAction,
    renameProjectAction,
    deleteProjectAction,
    modelName,
    conn,
    usage,
    view,
    setView,
    setMobilePanel,
    orchRunning,
    health,
    restartGatewayAction,
    approvals,
    setApprovalsOpen,
    failures,
    setFailuresOpen,
    setNaverOpen,
    setDeckOpen,
    setDeliverOpen,
    setFundOpen,
    setLedgerOpen,
    decisions,
  } = useVE();
  const pendingApprovals = approvals.filter((a) => a.status === "pending").length;
  // 금지 항목 수를 뱃지에 띄운다 — 0이면 "이 프로젝트엔 금지가 등록돼 있지 않다"가 한눈에 보인다
  const banCount = decisions.filter(isRejection).length;
  const price = priceFor(modelName);
  const costLabel =
    price.inPrice === 0 && price.outPrice === 0
      ? /NVIDIA/i.test(price.label)
        ? "크레딧"
        : "$0"
      : fmtUsd(estimateCost(modelName, usage.input, usage.output));
  const connColor = conn === "connected" ? "var(--ok)" : conn === "connecting" ? "var(--warn)" : "var(--err)";
  const connLabel =
    conn === "connected" ? "게이트웨이 연결됨" : conn === "connecting" ? "연결 중…" : "연결 안 됨";
  const current = projects.find((p) => p.id === activeProject);

  // 시스템 신호등 — 전부 정상 🟢 / 일부 🟡 / 핵심(게이트웨이) 죽음 🔴
  const hItems = health
    ? [
        { name: health.aiRuntime === "subscription" ? "구독 로그인 연결" : "게이트웨이", ok: health.aiReady ?? health.gateway, core: true },
        { name: "Ollama(로컬 모델)", ok: health.ollama, core: false },
        { name: "SD(아트 인턴)", ok: health.sd, core: false },
        { name: "옵시디안 볼트", ok: health.vault, core: false },
      ]
    : [];
  const hBad = hItems.filter((i) => !i.ok && (health?.aiRuntime !== "subscription" || i.core));
  const hLight = !health ? "⚪" : hBad.some((i) => i.core) ? "🔴" : hBad.length > 0 ? "🟡" : "🟢";
  const hTitle = !health
    ? "시스템 상태 확인 중…"
    : hBad.length === 0
      ? "기본 실행 준비 완료 · 추가 연결은 선택 사항"
      : `문제: ${hBad.map((i) => i.name).join(", ")} — 클릭하면 게이트웨이 재시작`;

  const onHealthClick = async () => {
    if (health?.aiRuntime === "subscription") {
      await uiAlert("구독 실행 상태", `${health.aiReady ? "구독 로그인 확인됨" : "시스템 상태센터에서 Claude 또는 ChatGPT 구독에 로그인하세요."}\nOllama·NVIDIA API·OpenClaw는 선택 사항입니다. 실제 응답 성공은 모델 자동 배치 · 실제 실행에서 확인하세요.`);
      return;
    }
    if (!health || hBad.length === 0) return;
    if (!health.gateway) {
      const ok = await uiConfirm("게이트웨이가 응답하지 않습니다", {
        message: "지금 재시작할까요? (~10초, 진행 중인 에이전트 호출은 끊깁니다)",
        confirmLabel: "🔄 재시작",
      });
      if (ok) {
        await restartGatewayAction().catch((e) => uiAlert("재시작 실패", String(e?.message ?? e)));
      }
      return;
    }
    await uiAlert(
      "시스템 상태",
      hItems.map((i) => `${i.ok ? "✅" : "❌"} ${i.name}`).join("\n") +
        (!health.sd ? "\n\nSD는 ArtIntern-SD.bat 또는 런처로 켤 수 있습니다." : "")
    );
  };

  const onCreate = async () => {
    const name = await uiPrompt("새 프로젝트 이름", { defaultValue: "새 게임 프로젝트" });
    if (name?.trim()) void createProjectAction(name.trim());
  };
  const onRename = async () => {
    const name = await uiPrompt("프로젝트 이름 변경", { defaultValue: current?.name ?? "" });
    if (name?.trim()) void renameProjectAction(name.trim());
  };
  const onDelete = async () => {
    if (!current) return;
    if (orchRunning) {
      await uiAlert("삭제 불가", "오케스트레이션이 진행 중입니다. 끝난 뒤 삭제하세요.");
      return;
    }
    const ok = await uiConfirm(`"${current.name}" 프로젝트를 삭제할까요?`, {
      message: "프로젝트는 휴지통(workspace/.trash)으로 이동합니다 — 실수라면 파일 탐색기에서 복구할 수 있습니다.",
      confirmLabel: "🗑 삭제",
      danger: true,
    });
    if (ok) void deleteProjectAction(current.id);
  };
  const switchView = (v: "orch" | "chat" | "office" | "data" | "gdd") => {
    setView(v);
    setMobilePanel("work");
  };

  const nameCounts = new Map<string, number>();
  for (const project of projects) nameCounts.set(project.name, (nameCounts.get(project.name) ?? 0) + 1);
  const pages = [
    ["office","사무실","팀 · 회의"], ["orch","작업판","오케스트레이션 · 역할 배정"],
    ["chat","채팅","대화 · 파일 첨부"], ["data","데이터","밸런스 · Unity 씬 담당"],
    ["gdd","기획서","GDD · 공동 편집"],
  ] as const;
  const destinations: [string,()=>void][] = [
    ["보고서함 · 회의록과 검토 결과",reports], ["에셋 대장 · 원본과 리터치 비교",onLedger],
    ["아트 보관함 · 시안 검색",()=>useVE.getState().openDocViewer("art")],
    ...pages.map(([id,label,hint]):[string,()=>void]=>[label+" · "+hint,()=>switchView(id)]),
    ["사내 앱 인수표 · 옵시디안 진행률과 검증 기록",()=>setAcceptanceOpen(true)],
    ["목표 · 완료 감독과 검증 기록",()=>{setGoalTarget(undefined);setGoalOpen(true)}],
    ["시스템 · AI 연결과 백업",()=>window.dispatchEvent(new CustomEvent("ve:open-readiness"))],
    ["Gemini · 이미지와 문서 검토",()=>window.dispatchEvent(new Event("ve:gemini"))],
    ["게임 제작 스킬 · MCP 도구 서버",()=>setMcpOpen(true)],
    ["승인 대기 · "+pendingApprovals+"건",()=>setApprovalsOpen(true)],
    ["사용량 · 비용",()=>setUsageOpen(true)],
    ["결정·기각 원장 · 금지 "+banCount+"건",()=>setLedgerOpen(true)],
    ["납품물 · 파일 열기",()=>setDeliverOpen(true)],
    ["발표자료 · 슬라이드",()=>setDeckOpen(true)],
    ["기초 점검 · 기획서 누락",()=>setFundOpen(true)],
    ["네이버 리서치 · 검색",()=>setNaverOpen(true)],
  ];
  const results=destinations.filter(([label])=>query.trim().toLowerCase().split(/\s+/).every(q=>label.toLowerCase().includes(q)));
  const choose=(open:()=>void)=>{menu.current?.close();open()};
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">◮</span>
        <span className="brand-name">Vision Engine</span>
      </div>
      <div className="project-ctl" title="게임 프로젝트 전환/관리">
        <select aria-label="작업 프로젝트" value={activeProject} onChange={(e) => void setActiveProject(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {nameCounts.get(p.name)! > 1 ? p.name + " · " + p.id : p.name}
            </option>
          ))}
        </select>
        <button className="btn tiny" onClick={() => void onCreate()} title="새 프로젝트">
          ＋
        </button>
        <button className="btn tiny" onClick={() => void onRename()} title="이름 변경">
          ✏️
        </button>
        <button className="btn tiny danger-hover" onClick={() => void onDelete()} title="프로젝트 삭제 (휴지통으로 이동)">
          🗑
        </button>
      </div>
      <nav className="view-tabs" aria-label="작업 화면">
        {pages.map(([id,label,hint])=>{
          const active=view===id || (view==="studio"&&id==="office");
          return <button key={id} title={hint} aria-current={active?"page":undefined}
            className={active?"active":""} onClick={()=>switchView(id)}>{label}</button>;
        })}
      </nav>
      <div className={width<640?"topbar-right view-tabs":"topbar-right"}>
        {!compact&&<><button className="badge" onClick={reports}>보고서함</button>
          <button className="badge" onClick={onLedger}>에셋 대장</button></>}
        <button className="btn small" aria-haspopup="dialog" onClick={()=>{
          setQuery(""); menu.current?.showModal();menu.current?.querySelector("input")?.focus();
        }}>전체 메뉴</button>
        {createPortal(<dialog ref={menu} aria-label="전체 메뉴" className="dialog-input" onKeyDown={e=>e.stopPropagation()}>
          <div className={width<560?"knowledge-form":"dialog-box"}>
            <strong className="dialog-title">어떤 작업을 할까요?</strong>
            <input type="search" className="dialog-input" aria-label="메뉴 검색" placeholder="보고서, 에셋, 밸런스, MCP…"
              value={query} onChange={e=>setQuery(e.target.value)}
              onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing&&results.length===1)choose(results[0][1])}}/>
            <button className="btn small" onClick={()=>menu.current?.close()}>메뉴 닫기</button>
            {!results.length&&<p role="status">일치하는 메뉴가 없습니다. 검색어를 지워 다시 찾아보세요.</p>}
            {results.map(([label,open])=><button className="btn" key={label} onClick={()=>choose(open)}>{label}</button>)}
          </div>
        </dialog>,document.body)}
        {acceptanceOpen && <AcceptanceLedger onClose={()=>setAcceptanceOpen(false)}/>}
        {!compact&&<>
        <button className="badge" onClick={() => { setGoalTarget(undefined); setGoalOpen(true); }} aria-label="목표 작업판" title="목표 작업판 — 범위 승인·구독 실행·검증·복구·산출물">
          🎯<span className="lbl"> 목표</span>
        </button>
        <button className="badge" onClick={() => window.dispatchEvent(new CustomEvent("ve:open-readiness"))} aria-label="시스템 상태센터" title="시스템 상태센터 — 실행 환경·AI 연결·보안·백업·업데이트 관리">
          ⚙️<span className="lbl"> 시스템</span>
        </button>
        <button className="badge" onClick={() => setMcpOpen(true)} title="MCP 허브와 게임 제작 스킬" aria-label="MCP 도구 서버">
          🔌<span className="lbl"> MCP</span>
        </button>
        </>}
        <button
          className={`badge approval-badge ${pendingApprovals > 0 ? "hot" : ""}`}
          onClick={() => setApprovalsOpen(true)}
          aria-label={"승인 대기 "+pendingApprovals+"건"} title="승인 대기 — PM이 상신한 초중대 사항 결재함"
        >
          🔔{pendingApprovals > 0 ? ` ${pendingApprovals}` : ""}
        </button>
        {/* 🗂️ 오류함 — 재시도(5초→2분)까지 실패한 호출이 있을 때만 보인다 */}
        {failures.length > 0 && (
          <button
            className="badge failure-badge"
            onClick={() => setFailuresOpen(true)}
            title="오류함 — 재시도 후에도 실패한 게이트웨이 호출 (원인 분석용으로 보관됩니다)"
          >
            🗂️ {failures.length}
          </button>
        )}
        {/* 좁은 창에서 말줄임되므로 툴팁에 모델명을 넣는다 — "현재 모델"만 있으면 정작 이름을 못 본다 */}
        <span className="badge model-badge" title={`현재 모델 — ${modelName}`}>
          🧠 {modelName}
        </span>
        {/* 좁아지면 숫자만 접고 🪙는 남긴다 — 이 배지가 사용량 패널을 여는 유일한 입구라 숨기면 안 된다 */}
        <button className="badge usage-badge" onClick={() => setUsageOpen(true)} aria-label="사용량과 비용" title="토큰 사용량·추정 비용·비용 가드 설정">
          🪙
          <span className="lbl" hidden={width<1650}>
            {" "}
            {usage.calls}회 · {(usage.input + usage.output).toLocaleString()}tk{usage.estimated ? "≈" : ""} · {costLabel}
          </span>
        </button>
        <button className="health-light" onClick={() => void onHealthClick()} title={hTitle}>
          {hLight}
        </button>
        <span className="conn" title={connLabel}>
          <i style={{ background: connColor }} /> <span className="conn-label">{connLabel}</span>
        </span>
      </div>
      {usageOpen && <UsagePanel onClose={() => setUsageOpen(false)} />}
      {mcpOpen && createPortal(<McpPanel onClose={() => setMcpOpen(false)} />, document.body)}
      {goalOpen && <LazyDevTaskPanel agentId="ugp" initialGoal initialGoalId={goalTarget} initialGoalRequest={goalRequest} onClose={() => setGoalOpen(false)} />}
    </header>
  );
}
