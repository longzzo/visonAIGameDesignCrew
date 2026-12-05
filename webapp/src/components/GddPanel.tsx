import {DocumentInvites} from "./DocumentInvites";
import { useEffect, useMemo, useState } from "react";
import type { GddChoice } from "../../shared/gdd-edit";
import { AGENTS, AGENT_MAP } from "../lib/agents";
import { uiConfirm } from "../lib/dialog";
import { readGddDraft } from "../lib/gdd";
import { reportMatches, downloadReport } from "../lib/reports";
import { useVE } from "../store";
import { Markdown } from "./Markdown";
import { ReportVerifyFlow } from "./ReportVerifyFlow";

function fmtTs(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

/** full = 📄 GDD 탭(메인 영역) 모드 — 접기 없이 항상 펼침, 전폭 렌더 */
export function GddPanel({ full = false }: { full?: boolean } = {}) {
  const {
    activeProject,
    gdd,
    gddMtime,
    gddRevision,
    gddEditing,
    gddDraft,
    gddEditBase,
    gddEditConflict,
    gddError,
    gddNotice,
    gddSaving,
    setGddEditing,
    setGddDraft,
    discardGddDraft,
    saveGddDraft,
    loadGdd,
    reflectToGdd,
    gddVersions,
    loadGddVersions,
    gddPreview,
    previewGddVersion,
    closeGddPreview,
    restoreGdd,
    reports,
    loadReports,
    reportPreview,
    openReport,
    closeReportPreview,
    removeReport,
    agentStatus,
    livePeek,
    cards,
    openDocViewer,
  } = useVE();
  const [choices, setChoices] = useState<Record<string, GddChoice>>({});
  useEffect(() => { setChoices({}); }, [gddEditConflict]);
  const unresolved = gddEditConflict?.items.some(item => !choices[item.key]);
  const hasDraft = useMemo(() => !gddEditing && !!readGddDraft(activeProject), [activeProject, gddEditing]);
  const [dragOver, setDragOver] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const [showReports, setShowReports] = useState(false);
  const [reportQuery, setReportQuery] = useState("");
  const [collapsedRaw, setCollapsed] = useState<boolean>(() => {
    // 기본 접힘 — 오너 요청: 마스터 GDD는 화면에서 접어두고 필요할 때만 펼친다 ("0"으로 펼침을 저장한 경우만 예외)
    try {
      return localStorage.getItem("ve-gdd-collapsed") !== "0";
    } catch {
      return true;
    }
  });
  const collapsed = full ? false : collapsedRaw; // 📄 GDD 탭에서는 항상 펼침
  const toggleCollapsed = () => {
    setCollapsed((c) => {
      const n = !c;
      try {
        localStorage.setItem("ve-gdd-collapsed", n ? "1" : "0");
      } catch {
        /* noop */
      }
      return n;
    });
  };

  // 지금 작업 중인 에이전트들 — 실시간으로 쓰고 있는 텍스트를 GDD 위에서 읽는다
  const runningAgents = AGENTS.filter((a) => agentStatus[a.id] === "running");

  const toggleVersions = () => {
    const next = !showVersions;
    setShowVersions(next);
    setShowReports(false);
    if (next) void loadGddVersions();
  };

  const toggleReports = () => {
    const next = !showReports;
    setShowReports(next);
    setShowVersions(false);
    if (next) void loadReports();
  };

  const onRestore = (ts: number) => {
    void uiConfirm(`${fmtTs(ts)} 버전으로 GDD를 되돌릴까요?`, {
      message: "현재 버전도 히스토리에 남으므로 다시 되돌릴 수 있습니다.",
      confirmLabel: "⏪ 복원",
    }).then((ok) => {
      if (ok) {
        if (useVE.getState().activeProject !== activeProject) return;
        void restoreGdd(ts, gddRevision);
        setShowVersions(false);
      }
    });
  };

  const scrollToSection = (prefix: string) => {
    const container = document.querySelector(".gdd-content");
    if (!container) return;
    const heads = container.querySelectorAll("h2");
    for (const h of heads) {
      if (h.textContent?.trim().startsWith(prefix.replace("## ", ""))) {
        h.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
    }
  };

  return (
    <aside
      className={`gdd-panel ${full ? "gdd-main" : ""} ${dragOver ? "drag-over" : ""}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/x-ve-agent")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const agentId = e.dataTransfer.getData("application/x-ve-agent");
        const text = e.dataTransfer.getData("text/plain");
        if (agentId && text) void reflectToGdd(agentId, text);
      }}
    >
      <div className="panel-head">
        <div className="head-meta">
          <div className="head-name">{reportPreview ? "📋 보고서" : "📄 마스터 GDD"}</div>
          <div className="head-role dim">
            {reportPreview
              ? `${AGENT_MAP[reportPreview.agent]?.name ?? reportPreview.agent} — ${fmtTs(reportPreview.ts)}`
              : gddPreview
                ? `과거 버전 미리보기 — ${fmtTs(gddPreview.ts)}`
                : gddMtime
                  ? `갱신: ${new Date(gddMtime).toLocaleTimeString("ko-KR", { hour12: false })}`
                  : "실시간 미리보기"}
          </div>
        </div>
        <div className="gdd-tools">
          {!gddEditing && <button type="button" className="btn tiny"
            onClick={() => openDocViewer("reports")}
            title="현재 프로젝트의 보고서함 열기">
            보고서함{reports.length > 0 ? ` (${reports.length})` : ""}
          </button>}
          {!gddEditing && !full && (
            <button
              className={`btn tiny ${collapsed ? "primary" : ""}`}
              onClick={toggleCollapsed}
              title={collapsed ? "마스터 GDD 펼치기" : "마스터 GDD 접기"}
            >
              {collapsed ? "▸ 펼치기" : "▾ 접기"}
            </button>
          )}
          {gddEditing ? (
            <>
              <button className="btn tiny primary" disabled={gddSaving || unresolved} onClick={() => void saveGddDraft(gddEditConflict ? { revision: gddEditConflict.revision, choices } : undefined)}>
                {gddSaving ? "저장 중…" : gddEditConflict?.items.length ? "선택한 내용 저장" : "💾 저장"}
              </button>
              <button className="btn tiny" disabled={gddSaving} onClick={() => setGddEditing(false)}>
                편집 닫기
              </button>
              {gddDraft !== gddEditBase && <button className="btn tiny" disabled={gddSaving} onClick={() => void uiConfirm("저장하지 않은 초안을 지울까요?", {
                message: "이 탭의 초안을 지웁니다. 팀이 함께 보는 기획서는 보존됩니다.", confirmLabel: "초안 버리기", danger: true,
              }).then(confirmed => {
                const state = useVE.getState();
                if (confirmed && state.activeProject === activeProject && state.gddDraft === gddDraft) discardGddDraft();
              })}>초안 버리기</button>}
            </>
          ) : (
            !collapsed && (
              <>
                <button
                  className="btn tiny primary"
                  onClick={() => openDocViewer("gdd")}
                  title="마스터 GDD를 넓은 전체화면으로 — 목차 내비게이션 + 읽기 좋은 폭"
                >
                  ⛶ 크게
                </button>
                <button className="btn tiny" onClick={() => openDocViewer("art")} title="아트 보관함 — 생성된 컨셉 아트">
                  🖼️
                </button>
                <button className={`btn tiny ${showVersions ? "primary" : ""}`} onClick={toggleVersions} title="버전 히스토리">
                  🕘
                </button>
                <button className="btn tiny" onClick={() => setGddEditing(true)} disabled={!!gddPreview || !!reportPreview || !gddRevision}>
                  {hasDraft ? "✏️ 초안 이어서 편집" : "✏️ 편집"}
                </button>
                <button className="btn tiny" onClick={() => void loadGdd()} title="파일에서 다시 읽기">
                  🔄
                </button>
              </>
            )
          )}
        </div>
      </div>

      {!collapsed && !gddEditing && !reportPreview && !gddPreview && (
        <div className="gdd-legend dim">
          {activeProject && <DocumentInvites key={activeProject} project={activeProject} file="GDD.md"/>} 팀이 작성하는 기획서입니다 · <b>⛶ 크게</b>로 넓게 읽기 · <b>✏️</b> 직접 편집 · 대화 결과를 드래그해 반영
        </div>
      )}
      {!collapsed && gddNotice && <div className="gdd-legend" role="status">{gddNotice}</div>}
      {!collapsed && gddEditing && gdd !== gddEditBase && <div className="gdd-legend dim" role="status">다른 저장이 들어왔습니다. 저장할 때 두 버전을 대조합니다.</div>}
      {!collapsed && gddError && <div className="preview-banner" role="alert">{gddError}</div>}

      {/* 작업 중 실시간 텍스트 창 — 지금 쓰고 있는 내용을 GDD 위에서 바로 읽는다 (접어도 보임) */}
      {runningAgents.length > 0 && (
        <div className="gdd-live">
          <div className="gdd-live-head">
            <span className="gdd-live-dot" /> 작업 중 · {runningAgents.length}명
          </div>
          {runningAgents.map((a) => {
            const peek = livePeek[a.id]?.trim();
            const phase = cards[a.id]?.phase;
            return (
              <div key={a.id} className="gdd-live-item">
                <div className="gdd-live-who" style={{ color: a.color }}>
                  {a.emoji} {a.name}
                  {phase && <span className="gdd-live-phase"> · {phase}</span>}
                </div>
                {peek && <div className="gdd-live-text">{peek}</div>}
              </div>
            );
          })}
        </div>
      )}

      {!collapsed && (
        <>
      {showReports && (
        <div className="version-drawer">
          {reports.length === 0 && (
            <div className="dim">
              아직 보고서가 없습니다. 에이전트 1:1 대화의 <b>📋 보고서</b> 버튼으로 명세서를 요청해 보세요.
            </div>
          )}
          {reports.length > 4 && (
            <input
              className="list-search"
              value={reportQuery}
              onChange={(e) => setReportQuery(e.target.value)}
              placeholder="🔎 보고서 검색 (제목·번호·에셋 ID·버전·작성자)"
            />
          )}
          {reports
            .filter(r => reportMatches(r, reportQuery, AGENT_MAP[r.agent]?.name, activeProject))
            .map((r) => {
            const a = AGENT_MAP[r.agent];
            const ref = r.assetReview ?? r.assetComparison;
            return (
              <div key={r.ts} className={`version-item ${reportPreview?.ts === r.ts ? "active" : ""}`}>
                <button className="version-time" onClick={() => void openReport(r.ts)} title="이 보고서 열기">
                  {a?.emoji ?? "📋"} {r.title} {ref && <small className="dim">{ref.id} · 대장 v{ref.revision}</small>} <span className="dim">({fmtTs(r.ts)} · {(r.size / 1000).toFixed(1)}천자)</span>
                </button>
                <button
                  className="btn tiny"
                  onClick={() => {
                    void uiConfirm(`보고서 "${r.title}"를 삭제할까요?`, {
                      message: "휴지통(.trash)으로 이동합니다 — 실수라면 파일 탐색기에서 복구할 수 있습니다.",
                      confirmLabel: "🗑 삭제",
                      danger: true,
                    }).then((ok) => ok && void removeReport(r.ts));
                  }}
                  title="삭제 (휴지통으로)"
                >
                  🗑
                </button>
              </div>
            );
          })}
        </div>
      )}

      {reportPreview && (
        <>
          <div className="preview-banner">
            📋 보고서를 보고 있습니다
            <button className="btn tiny primary" onClick={() => downloadReport(reportPreview)}>
              ⬇️ .md 다운로드
            </button>
            <button className="btn tiny" onClick={closeReportPreview}>
              GDD로 돌아가기
            </button>
          </div>
          <div className="report-verify-wrap">
            <ReportVerifyFlow ts={reportPreview.ts} agentId={reportPreview.agent} />
          </div>
        </>
      )}

      {showVersions && (
        <div className="version-drawer">
          {gddVersions.length === 0 && <div className="dim">저장된 버전이 없습니다. GDD가 변경될 때마다 자동 저장됩니다.</div>}
          {gddVersions.map((v) => (
            <div key={v.ts} className={`version-item ${gddPreview?.ts === v.ts ? "active" : ""}`}>
              <button className="version-time" onClick={() => void previewGddVersion(v.ts)} title="이 버전 미리보기">
                🕘 {fmtTs(v.ts)} <span className="dim">({(v.size / 1024).toFixed(1)}KB)</span>
              </button>
              <button className="btn tiny" onClick={() => onRestore(v.ts)}>
                복원
              </button>
            </div>
          ))}
        </div>
      )}

      {gddPreview && (
        <div className="preview-banner">
          ⏪ 과거 버전을 보고 있습니다
          <button className="btn tiny primary" onClick={() => onRestore(gddPreview.ts)}>
            이 버전으로 복원
          </button>
          <button className="btn tiny" onClick={closeGddPreview}>
            현재로 돌아가기
          </button>
        </div>
      )}

      <div className="section-chips">
        {AGENTS.filter((a) => !a.staff).map((a) => (
          <button key={a.id} className="chip mini" onClick={() => scrollToSection(a.section)} title={a.name}>
            {a.emoji} {a.sectionTitle}
          </button>
        ))}
      </div>

      {gddEditing ? (
        gddEditConflict?.items.length ? <section className="gdd-content md" aria-label="기획서 충돌 비교">
          <button type="button" className="btn small" disabled={gddSaving} onClick={() => setGddDraft(gddDraft)}>초안 다시 편집</button>
          {gddEditConflict.items.map(item => <fieldset key={item.key}>
            <legend>{item.title}</legend>
            <details><summary>편집을 시작한 버전</summary><pre>{item.base || "(비어 있음)"}</pre></details>
            <details open><summary>최신 저장본</summary><pre>{item.saved || "(비어 있음)"}</pre></details>
            <details open><summary>내 편집본</summary><pre>{item.mine || "(비어 있음)"}</pre></details>
            <label>적용할 내용 <select className="model-select" aria-label={`${item.title} 적용할 내용`} value={choices[item.key] ?? ""} disabled={gddSaving}
              onChange={event => setChoices(previous => ({ ...previous, [item.key]: event.target.value as GddChoice }))}>
              <option value="">선택하세요</option>
              <option value="saved">최신 저장본</option>
              <option value="mine">내 편집본</option>
            </select></label>
          </fieldset>)}
        </section> : <textarea className="gdd-editor" aria-label="마스터 GDD 편집" disabled={gddSaving} value={gddDraft} onChange={(e) => setGddDraft(e.target.value)} spellCheck={false} />
      ) : (
        <div className="gdd-content">
          <Markdown
            text={
              reportPreview
                ? reportPreview.markdown
                : gddPreview
                  ? gddPreview.markdown
                  : gdd || "_GDD를 불러오는 중…_"
            }
          />
        </div>
      )}
        </>
      )}
      {collapsed && !runningAgents.length && (
        <div className="gdd-collapsed-note dim">마스터 GDD가 접혀 있습니다 — 상단 ▸ 펼치기로 다시 엽니다.</div>
      )}
      {dragOver && <div className="drop-veil">여기에 놓으면 해당 에이전트의 GDD 섹션에 반영됩니다</div>}
    </aside>
  );
}
