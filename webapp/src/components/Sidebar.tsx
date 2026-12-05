import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AGENTS } from "../lib/agents";
import { uiAlert, uiConfirm } from "../lib/dialog";
import {
  getModelsInfo,
  simpleRouteHint,
  saveSubscriptionSettings,
  setAgentModels,
  switchModel,
  type ModelsInfo,
  type SubscriptionSettings,
} from "../lib/models";
import { KnowledgeStudio } from "./KnowledgeStudio";
import { SubscriptionAllocation } from "./SubscriptionAllocation";
import { notifyEnabled, setNotifyEnabled } from "../lib/notify";
import { useVE } from "../store";

import { LazyDevTaskPanel } from "./LazyDevTaskPanel";

const STATUS_LABEL: Record<string, string> = {
  idle: "대기",
  running: "작업 중",
  done: "완료",
  error: "오류",
};

export function Sidebar() {
  const {
    agentStatus,
    activeAgent,
    selectAgent,
    view,
    conn,
    connDetail,
    reconnect,
    agentHealth,
    healthRunning,
    healthCheck,
    braveOk,
    modelName,
    setModelName,
    reports,
    readReports,
    knowledge,
    openProfile,
    obsidianNotes,
    approvals,
    setApprovalsOpen,
    activeProject,
  } = useVE();
  const obsidianNew = obsidianNotes.filter((n) => n.state !== "learned").length;
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [allocationOpen, setAllocationOpen] = useState(false);
  const [supervisorOpen, setSupervisorOpen] = useState(false);
  const [notifyOn, setNotifyOn] = useState(notifyEnabled());

  // 에이전트별 읽지 않은 보고서 수 — 확인 여부 배지
  const unreadByAgent: Record<string, number> = {};
  for (const r of reports) {
    if (!readReports.includes(r.ts)) unreadByAgent[r.agent] = (unreadByAgent[r.agent] ?? 0) + 1;
  }

  // 에이전트별 승인 대기 수 — 안건이 "어디서 왜" 나왔는지 보이게(오너 지적 2026-07-15).
  // 상신자의 대화방에 어디서·왜·근거·승인 시 무슨 일이 적혀 있으므로, 배지를 그 문으로 쓴다.
  const approvalsByAgent: Record<string, number> = {};
  for (const a of approvals) {
    if (a.status !== "pending") continue;
    const id = /^meeting:(.+)$/.exec(a.source ?? "")?.[1];
    if (id) approvalsByAgent[id] = (approvalsByAgent[id] ?? 0) + 1;
  }

  const healthDone = Object.keys(agentHealth).length;
  const healthOk = Object.values(agentHealth).filter((h) => h.ok).length;

  const [models, setModels] = useState<ModelsInfo | null>(null);
  const fallbackSettings = useRef<HTMLDetailsElement>(null);
  const fallbackTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const panel = fallbackSettings.current;
      if (!panel) {
        void uiAlert("연결 설정", "AI 모델 목록에서 구독 연결 상태를 확인한 뒤 다시 열어 주세요.");
        return;
      }
      const trigger = (event as CustomEvent).detail;
      fallbackTrigger.current = trigger instanceof HTMLButtonElement ? trigger : null;
      useVE.getState().setMobilePanel("agents");
      panel.open = true;
      requestAnimationFrame(() => {
        panel.querySelector("summary")?.focus();
        panel.scrollIntoView({ block: "center" });
      });
    };
    window.addEventListener("ve:open-fallback-settings", open);
    return () => window.removeEventListener("ve:open-fallback-settings", open);
  }, []);
  const [switching, setSwitching] = useState(false);
  const [subscriptionDraft, setSubscriptionDraft] = useState<SubscriptionSettings>({
    claudeModel: "",
    codexModel: "",
    routingMode: "role-aware",
    simpleSubscriptionDefault: false,
    simpleLocalEnabled: true,
    localFallbackEnabled: false,
    apiFallbackEnabled: false,
    apiFallbackModel: "",
  });
  /** 역할별 모델 초안 — "적용"을 눌러야 실제 반영(게이트웨이 재시작 1회) */
  const [agentDraft, setAgentDraft] = useState<Record<string, string>>({});
  const refreshModels = () => {
    void getModelsInfo()
      .then((info) => {
        setModels(info);
        setAgentDraft(info.agents);
        if (info.subscription) {
          setSubscriptionDraft({
            claudeModel: info.subscription.claudeModel,
            codexModel: info.subscription.codexModel,
            routingMode: info.subscription.routingMode,
            simpleSubscriptionDefault: info.subscription.simpleSubscriptionDefault === true,
            simpleLocalEnabled: info.subscription.simpleLocalEnabled !== false,
            localFallbackEnabled: info.subscription.localFallbackEnabled,
            apiFallbackEnabled: info.subscription.apiFallbackEnabled,
            apiFallbackModel: info.subscription.apiFallbackModel,
          });
        }
      })
      .catch(() => setModels(null));
  };
  useEffect(refreshModels, []);

  const draftDirty =
    models !== null && AGENTS.some((a) => (agentDraft[a.id] ?? models.current) !== (models.agents[a.id] ?? models.current));

  const onApplyAgentModels = async () => {
    if (!models || !draftDirty || switching) return;
    const changed: Record<string, string> = {};
    for (const a of AGENTS) {
      const next = agentDraft[a.id];
      if (next && next !== models.agents[a.id]) changed[a.id] = next;
    }
    const ok = await uiConfirm(`역할별 모델 적용 (${Object.keys(changed).length}명 변경)`, {
      message: "게이트웨이가 재시작됩니다(약 10초). 진행할까요?",
      confirmLabel: "✅ 적용",
    });
    if (!ok) return;
    setSwitching(true);
    void setAgentModels(changed)
      .then(() => {
        setModels({ ...models, agents: { ...models.agents, ...changed } });
        void uiAlert("역할별 모델 적용 완료", "게이트웨이 재시작 중입니다. 10초 뒤 🩺 전원 점검으로 확인해 보세요.");
      })
      .catch((e) => void uiAlert("적용 실패", e.message))
      .finally(() => setSwitching(false));
  };

  const onSwitchModel = async (id: string) => {
    if (!models || id === models.current || switching) return;
    const opt = models.options.find((o) => o.id === id);
    const subscription = id === "subscription/auto";
    const ok = await uiConfirm(subscription ? "역할별 자동 배정으로 전환할까요?" : `모든 에이전트를 "${opt?.label ?? id}"(으)로 전환할까요?`, {
      message: subscription
        ? "요약·분류는 역할에 설정한 간단한 작업 경로로 실행합니다. 기획·개발은 역할별 구독 배정을 사용합니다."
        : "OpenClaw 고급 모드로 전환하고 게이트웨이를 재시작합니다(약 10초).",
      confirmLabel: "전환",
    });
    if (!ok) return;
    setSwitching(true);
    void switchModel(id)
      .then(async () => {
        setModelName(id);
        const agents = subscription ? models.agents : Object.fromEntries(AGENTS.map((a) => [a.id, id]));
        setModels({ ...models, current: id, runtime: subscription ? "subscription" : "openclaw", agents });
        setAgentDraft(agents);
        await reconnect();
        void uiAlert("모델 전환 완료", subscription
          ? "역할별 자동 배정을 활성화했습니다. ‘모델 자동 배치 · 실제 실행’에서 역할별 모델과 호출 기록을 확인할 수 있습니다."
          : "OpenClaw 게이트웨이 재시작 중입니다. 잠시 뒤 🩺 전원 점검으로 확인해 보세요.");
      })
      .catch((e) => void uiAlert("전환 실패", e.message))
      .finally(() => setSwitching(false));
  };

  const subscriptionDirty = Boolean(models?.subscription) && (
    subscriptionDraft.claudeModel !== models?.subscription?.claudeModel
    || subscriptionDraft.codexModel !== models?.subscription?.codexModel
    || subscriptionDraft.routingMode !== models?.subscription?.routingMode
    || subscriptionDraft.simpleSubscriptionDefault !== (models?.subscription?.simpleSubscriptionDefault === true)
    || subscriptionDraft.simpleLocalEnabled !== (models?.subscription?.simpleLocalEnabled !== false)
    || subscriptionDraft.localFallbackEnabled !== models?.subscription?.localFallbackEnabled
    || subscriptionDraft.apiFallbackEnabled !== models?.subscription?.apiFallbackEnabled
    || subscriptionDraft.apiFallbackModel !== models?.subscription?.apiFallbackModel
  );

  const onSaveSubscriptionSettings = async () => {
    if (!models?.subscription || !subscriptionDirty || switching) return;
    setSwitching(true);
    try {
      const saved = await saveSubscriptionSettings(subscriptionDraft);
      setSubscriptionDraft(saved);
      setModels({ ...models, subscription: { ...models.subscription, ...saved } });
      await uiAlert("모델 설정 저장 완료", "다음 요청부터 저장한 설정을 사용합니다. 중단된 채팅은 대화에서 ‘같은 요청 다시 보내기’를 누르세요.");
      const trigger = fallbackTrigger.current;
      fallbackTrigger.current = null;
      if (trigger?.isConnected) {
        useVE.getState().setMobilePanel("work");
        requestAnimationFrame(() => trigger.focus());
      }
    } catch (error: any) {
      await uiAlert("설정 저장 실패", String(error?.message || error));
    } finally {
      setSwitching(false);
    }
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-title">에이전트</div>
      <ul className="agent-list">
        {AGENTS.map((a) => {
          const st = agentStatus[a.id] ?? "idle";
          const active = view === "chat" && activeAgent === a.id;
          const health = agentHealth[a.id];
          return (
            <li
              key={a.id}
              className={`agent-item ${active ? "active" : ""}`}
              onClick={() => selectAgent(a.id)}
              title={`${a.name} · ${a.role}`}
            >
              <span className="agent-emoji" style={{ background: a.color + "22", borderColor: a.color + "55" }}>
                {a.emoji}
              </span>
              <span className="agent-meta">
                <span className="agent-name">{a.name}</span>
                <span className="agent-role">{a.role}</span>
              </span>
              {approvalsByAgent[a.id] > 0 && (
                <span
                  className="approval-mark"
                  title={`${a.name}이(가) 상신한 승인 대기 ${approvalsByAgent[a.id]}건 — 클릭하면 결재함. 대화방에 "어디서·왜·근거·승인하면 무슨 일"이 적혀 있습니다`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setApprovalsOpen(true);
                  }}
                >
                  🔔{approvalsByAgent[a.id]}
                </span>
              )}
              {unreadByAgent[a.id] > 0 && (
                <span
                  className="report-badge"
                  title={`읽지 않은 보고서 ${unreadByAgent[a.id]}건 — GDD 패널 📋 또는 사무실 📋 탭에서 확인`}
                >
                  📋{unreadByAgent[a.id]}
                </span>
              )}
              {health && (
                <span
                  className={`health-mark ${health.ok ? "ok" : "bad"}`}
                  title={health.ok ? `응답 ${Math.round(health.ms / 1000)}초: ${health.reply ?? ""}` : health.error}
                >
                  {health.ok ? "✓" : "✗"}
                </span>
              )}
              <button
                className="profile-gear"
                onClick={(e) => {
                  e.stopPropagation();
                  openProfile(a.id);
                }}
                title="프로필 — 이 에이전트의 모델/API를 바꿉니다"
              >
                ⚙
              </button>
              <span className={`status-dot st-${st}`} title={STATUS_LABEL[st]} />
            </li>
          );
        })}
      </ul>
      <div className="sidebar-foot">
        <div className="model-box">
          <div className="model-box-title">🧠 AI 모델</div>
          {models ? (
            <>
              <select
                className="model-select"
                value={models.current}
                disabled={switching}
                onChange={(e) => void onSwitchModel(e.target.value)}
                title={models.options.find((o) => o.id === models.current)?.note ?? ""}
              >
                {models.options.map((o) => (
                  <option key={o.id} value={o.id} title={o.note}>
                    {o.label}
                    {o.note ? ` — ${o.note}` : ""}
                  </option>
                ))}
              </select>
              {models.runtime === "subscription" && (
                <>
                  <div className="subscription-route">
                    {models.subscription && <p>요약·분류 기본 경로 · {simpleRouteHint(models.subscription, models.providers.nvidia)}</p>}
                    <div>
                      <small>구독 연결</small>
                      <span className={models.subscription?.claude ? "ok" : "off"} title={models.subscription?.claudeDetail}>Claude {models.subscription?.claude ? "연결" : "미확인"}</span>
                      <span className={models.subscription?.codex ? "ok" : "off"} title={models.subscription?.codexDetail}>Codex {models.subscription?.codex ? "연결" : "미확인"}</span>
                    </div>
                    <small>역할별 지정이 우선합니다. 실제 호출은 실행 기록에서 확인하세요.</small>
                  </div>
                  <button className="btn small" onClick={() => setAllocationOpen(true)}>모델 자동 배치 · 실제 실행</button>
                  {models.subscription && <details className="agent-models" ref={fallbackSettings} onToggle={event => {
                    if (!event.currentTarget.open) fallbackTrigger.current = null;
                  }}>
                    <summary title="구독 로그인은 유지한 채 실제 CLI·SDK 실행 모델과 폴백 순서를 지정합니다">
                      ⚙️ 구독 모델·선택형 대체 연결
                    </summary>
                    <label className="agent-model-row">
                      <span className="agent-model-name">배치 방식</span>
                      <select
                        className="model-select mini"
                        value={subscriptionDraft.routingMode}
                        disabled={switching}
                        onChange={(event) => setSubscriptionDraft((draft) => ({
                          ...draft,
                          routingMode: event.target.value as SubscriptionSettings["routingMode"],
                        }))}
                      >
                        <option value="role-aware">역할별 자동 배치</option>
                        <option value="claude-first">모두 Claude 우선</option>
                        <option value="codex-first">모두 Codex 우선</option>
                      </select>
                    </label>
                    <label className="agent-model-row">
                      <span className="agent-model-name">Claude 모델</span>
                      <input
                        className="model-select mini"
                        value={subscriptionDraft.claudeModel}
                        disabled={switching}
                        placeholder="CLI 기본값"
                        onChange={(event) => setSubscriptionDraft((draft) => ({ ...draft, claudeModel: event.target.value }))}
                        title="비워 두면 Claude CLI의 현재 기본 모델을 사용합니다. 별칭 또는 전체 모델 ID를 입력할 수 있습니다."
                      />
                    </label>
                    <label className="agent-model-row">
                      <span className="agent-model-name">Codex 모델</span>
                      <input
                        className="model-select mini"
                        value={subscriptionDraft.codexModel}
                        disabled={switching}
                        placeholder="CLI 기본값"
                        onChange={(event) => setSubscriptionDraft((draft) => ({ ...draft, codexModel: event.target.value }))}
                        title="비워 두면 Codex의 현재 기본 모델을 사용합니다. 계정에 허용된 모델 ID를 입력하세요."
                      />
                    </label>
                    <label className="agent-model-row" title={models.subscription.localDetail}>
                      <span className="agent-model-name">로컬 자동 전환</span>
                      <input
                        type="checkbox"
                        checked={subscriptionDraft.localFallbackEnabled}
                        disabled={switching}
                        onChange={(event) => setSubscriptionDraft((draft) => ({ ...draft, localFallbackEnabled: event.target.checked }))}
                      />
                    </label>
                    <small className="dim">Ollama·API 키는 필수가 아닙니다. 대체 수단이 없으면 구독 한도 회복 후 재실행하세요.</small>
                    <label className="agent-model-row">
                      <span className="agent-model-name">간단한 작업의 공통 경로</span>
                      <select className="model-select mini" value={subscriptionDraft.simpleSubscriptionDefault ? "subscription" : "auto"} disabled={switching}
                        onChange={event => setSubscriptionDraft(draft => ({ ...draft, simpleSubscriptionDefault: event.target.value === "subscription" }))}>
                        <option value="auto">역할별 자동 · 로컬/NVIDIA 우선</option><option value="subscription">구독 사용 · Ollama와 API 키 없이 시작</option>
                      </select>
                    </label>
                    <small className="dim">역할에 별도로 지정한 요약·분류 경로가 우선합니다.</small>
                    <label className="agent-model-row">
                      <span className="agent-model-name">간단한 작업은 로컬로 먼저 처리</span>
                      <input type="checkbox" checked={subscriptionDraft.simpleLocalEnabled} disabled={switching}
                        onChange={event => setSubscriptionDraft(draft => ({ ...draft, simpleLocalEnabled: event.target.checked }))} />
                    </label>
                    {subscriptionDraft.localFallbackEnabled && !models.subscription.localReady && <small className="dim">로컬 대체 준비 필요: {models.subscription.localDetail}</small>}
                    <label className="agent-model-row">
                      <span className="agent-model-name">대체 API 모델</span>
                      <select className="model-select mini" value={subscriptionDraft.apiFallbackModel} disabled={switching}
                        onChange={event => setSubscriptionDraft(draft => ({ ...draft, apiFallbackModel: event.target.value, apiFallbackEnabled: false }))}>
                        <option value="">사용 안 함</option>
                        {models.options.filter(option => /^(github|nvidia)\//.test(option.id)).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                      </select>
                    </label>
                    <label><input type="checkbox" checked={subscriptionDraft.apiFallbackEnabled} disabled={switching || !subscriptionDraft.apiFallbackModel}
                      onChange={event => setSubscriptionDraft(draft => ({ ...draft, apiFallbackEnabled: event.target.checked }))} /> {subscriptionDraft.apiFallbackModel.startsWith("nvidia/personal/") ? "공개 자료 평가에 개인 NVIDIA 사용 허용 · 요청마다 확인" : "구독·로컬 사용 불가 시 선택한 API로 자동 전환 허용"}</label>
                    <small className="dim">외부 API는 별도 비용이 발생할 수 있고 요청·컨텍스트가 해당 제공자로 전송됩니다. 호출당 출력은 최대 2,048토큰이며 금액 한도는 아닙니다. 파일 구현은 하지 않습니다.</small>
                    <button className="btn small" onClick={() => void onSaveSubscriptionSettings()} disabled={!subscriptionDirty || switching}>
                      {switching ? "저장 중…" : subscriptionDirty ? "✅ 구독 설정 저장" : "저장됨"}
                    </button>
                  </details>}
                </>
              )}
              {models.runtime !== "subscription" && <details className="agent-models">
                <summary title="PM은 헤드급 모델, 팀원은 경량 모델처럼 역할마다 다른 모델을 배정할 수 있습니다">
                  ⚙️ 역할별 모델 (PM만 강하게 등)
                </summary>
                {AGENTS.map((a) => (
                  <div key={a.id} className="agent-model-row">
                    <span className="agent-model-name" title={a.role}>
                      {a.emoji} {a.name.replace(" 디자이너", "").replace(" 라이터", "").replace(" 전략가", "").replace(" 디렉터", "")}
                    </span>
                    <select
                      className="model-select mini"
                      value={agentDraft[a.id] ?? models.current}
                      disabled={switching}
                      onChange={(e) => setAgentDraft((d) => ({ ...d, [a.id]: e.target.value }))}
                    >
                      {models.options.filter((o) => o.id !== "subscription/auto").map((o) => (
                        <option key={o.id} value={o.id} title={o.note}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
                <button className="btn small" onClick={() => void onApplyAgentModels()} disabled={!draftDirty || switching}>
                  {switching ? "적용 중…" : draftDirty ? "✅ 적용 (게이트웨이 재시작)" : "변경 없음"}
                </button>
              </details>}
              <button className="btn small" onClick={() => window.dispatchEvent(new CustomEvent("ve:open-api-keys"))} title="사용자가 GitHub Models·NVIDIA·Brave 키를 직접 입력하고 보호 저장소에 등록합니다">
                🔐 AI·검색 키 관리 {braveOk ? "· 검색 등록됨" : ""}
              </button>
            </>
          ) : (
            <span className="dim">{modelName}</span>
          )}
        </div>
        <button className="btn small" onClick={() => setSupervisorOpen(true)}>완료 감독 · 목표 검증</button>
        <button className="btn small" onClick={() => void healthCheck()} disabled={healthRunning}>
          {healthRunning ? (
            <>
              <span className="spinner" /> 점검 중… ({healthDone}/{AGENTS.length})
            </>
          ) : healthDone > 0 ? (
            `🩺 전원 점검 (${healthOk}/${healthDone} 정상) — 다시`
          ) : (
            "🩺 에이전트 전원 점검"
          )}
        </button>
        <button
          className="btn small"
          onClick={() => setKnowledgeOpen(true)}
          title={`프로젝트 컨텍스트 토큰 예산·Obsidian 장기 기억·게임 기획 지식을 관리합니다${obsidianNew > 0 ? ` — 옵시디안 볼트에 학습 대기 노트 ${obsidianNew}건` : ""}`}
        >
          🧠 컨텍스트·지식{knowledge.length > 0 ? ` (${knowledge.length})` : ""}
          {obsidianNew > 0 && <span className="report-badge">🗃️{obsidianNew}</span>}
        </button>
        <button
          className="btn small"
          onClick={() => window.dispatchEvent(new Event("ve:open-mcp"))}
          title="MCP(Model Context Protocol) 도구 서버 — 파일시스템·git 등을 연결해 개발팀 에이전트가 실제 작업에 관여하게 합니다"
        >
          🔌 MCP 도구 서버
        </button>
        <button
          className="btn small"
          onClick={() => {
            const next = !notifyOn;
            setNotifyEnabled(next);
            setNotifyOn(next);
          }}
          title="회의·개발 작업·킷 생성이 끝나면 데스크톱 알림을 띄웁니다 (창이 백그라운드일 때만) — 던져놓고 다른 일 하다 돌아오세요"
        >
          {notifyOn ? "🔔 완료 알림 켜짐" : "🔕 완료 알림 꺼짐"}
        </button>
        {conn !== "connected" && (
          <button className="btn small" onClick={() => void reconnect()}>
            🔌 게이트웨이 재연결
          </button>
        )}
        {conn === "error" && <div className="conn-hint">{connDetail}</div>}
        <a className="webchat-link" href="http://127.0.0.1:18789" target="_blank" rel="noreferrer">
          OpenClaw 기본 WebChat 열기 ↗
        </a>
      </div>
      {knowledgeOpen && <KnowledgeStudio key={activeProject} onClose={() => setKnowledgeOpen(false)} />}
      {supervisorOpen && createPortal(
        <LazyDevTaskPanel agentId="td" initialGoal onClose={() => setSupervisorOpen(false)} />, document.body)}
      {allocationOpen && <SubscriptionAllocation onClose={() => setAllocationOpen(false)} />}
    </aside>
  );
}
