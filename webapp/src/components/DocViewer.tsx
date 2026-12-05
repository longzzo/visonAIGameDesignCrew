import { useEffect, useMemo, useRef, useState } from "react";
import { AGENT_MAP } from "../lib/agents";
import { reportMatches, parseReportReference, downloadReport, reportKind, listReports, type ReportInfo } from "../lib/reports";
import { openAssetResult, validAssetTarget } from "../lib/asset-activity";
import { artFileUrl } from "../lib/art";
import { AssetArchive } from "./AssetArchive";
import { uiAlert, uiConfirm, uiPrompt } from "../lib/dialog";
import { getNotionStatus, publishNotion, setupNotion, type NotionStatus } from "../lib/notionSync";
import { useVE } from "../store";
import { Markdown } from "./Markdown";
import { NotionStudio } from "./NotionStudio";
import { ReportVerifyFlow } from "./ReportVerifyFlow";
import { PlaytestReports } from "./PlaytestReports";
import { SteamReleasePanel } from "./SteamReleasePanel";
import { MobileReleasePanel } from "./MobileReleasePanel";
import { MOBILE_STORES, type MobileStore } from "../../shared/mobile-release";
import { inspectOfficeModel } from "../../shared/office-model-evidence.mjs";

function ReportReference({project, ts}: {project: string; ts: number}) {
  const [notice, setNotice] = useState("");
  const reference = `프로젝트 ${project} · 보고서 ${ts}`;
  async function copy() {
    try { await navigator.clipboard.writeText(reference); setNotice("복사했습니다."); }
    catch { setNotice("표시된 참조를 선택해 복사하세요."); }
  }
  return <div><code className="select-all break-all">{reference}</code>{" "}
    <button type="button" className="btn tiny" onClick={()=>void copy()}>보고서 참조 복사</button>{" "}
    <span role="status">{notice}</span></div>;
}

function ReportAssetRevision({project, id, revision}: {project: string; id: string; revision: number}) {
  const [attempt, setAttempt] = useState(0);
  const [current, setCurrent] = useState<number | "loading" | "error">("loading");
  useEffect(() => {
    const controller = new AbortController();
    async function check() {
      try {
        const query = new URLSearchParams({project, id, view: "revision"});
        const response = await fetch("/api/asset-pipeline?" + query, {signal: controller.signal, cache: "no-store"});
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!Number.isSafeInteger(result.revision) || result.revision < 1) throw new Error();
        if (!controller.signal.aborted) setCurrent(result.revision);
      } catch {
        if (!controller.signal.aborted) setCurrent("error");
      }
    }
    void check();
    return () => controller.abort();
  }, [project, id, attempt]);
  return <div>
    <p role="status">보고서 작성 당시 대장 개정 {revision} · {current === "loading" ? "현재 대장 확인 중…" :
      current === "error" ? "현재 대장 개정을 확인하지 못했습니다." :
      current === revision ? "조회한 대장과 개정이 같습니다." : `조회한 대장은 개정 ${current}입니다.`}</p>
    <button type="button" className="btn small" disabled={current === "loading"} onClick={() => {
      setCurrent("loading"); setAttempt(value => value + 1);
    }}>현재 개정 다시 확인</button>
  </div>;
}

function OfficeModelDownload() {
  const [open,setOpen] = useState(false);
  const [status,setStatus] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function checkSource() {
      try {
        const options = {signal: controller.signal, cache: "no-cache" as const};
        const [record, model] = await Promise.all([
          fetch("/office-village/memorial-source.json", options),
          fetch("/office-village/memorial.glb", options),
        ]);
        if (!record.ok || !model.ok) throw new Error();
        const [source, bytes] = await Promise.all([record.json(), model.arrayBuffer()]);
        const hash = await crypto.subtle.digest("SHA-256", bytes);
        const hex = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
        if (controller.signal.aborted) return;
        const evidence = inspectOfficeModel(source, hex);
        if (!evidence.fileMatches) {
          setStatus("모델 파일과 출처 기록이 일치하지 않습니다. 이 파일의 상업 이용 근거를 확인할 수 없습니다.");
        } else if (evidence.commercialUseConfirmed) {
          setStatus("파일 일치 · 출처 기록에 등록된 상업 이용 근거 · " + evidence.rightsEvidence);
        } else {
          setStatus("파일 일치 · 상업 이용 미확인. 게임에 포함하기 전에 생성 계정의 사용권 증빙을 확인하세요.");
        }
      } catch {
        if (!controller.signal.aborted) setStatus("모델과 출처 기록을 확인하지 못했습니다. 항목을 닫았다 다시 열어 재확인하세요.");
      }
    }
    void checkSource();
    return () => controller.abort();
  }, [open]);
  return <details className="knowledge-form" onToggle={event=>{
    setOpen(event.currentTarget.open);
    setStatus("모델 파일과 출처 기록을 대조하고 있습니다.");
  }}>
    <summary>사무실 공용 모델 · 길드 기념비</summary>
    <p>3D 사무실에 배치한 Meshy 모델을 내려받아 리터치할 수 있습니다.</p>
    <p role="status">{status}</p>
    <a className="btn small" href="/office-village/memorial.glb" download="memorial.glb">기념비 원본 GLB 다운로드</a>{" "}
    <a className="btn small" href="/office-village/memorial-source.json" download="memorial-source.json">출처 기록 다운로드</a>
  </details>;
}

/**
 * 전체화면 문서 뷰어 — GDD·보고서·아트 보관함을 큰 화면에서 본다.
 * 스토어의 docViewer 플래그로 어디서든 열 수 있는 전역 모달.
 *   · GDD:   왼쪽 섹션 목차 + 읽기 좋은 폭의 본문
 *   · 보고서: 왼쪽 목록 + 오른쪽 본문(가치검증 포함)
 *   · 아트:   생성된 컨셉 아트 갤러리 + "새 컨셉 아트"로 스튜디오 열기
 */
export function DocViewer() {
  const {
    docViewer: tab, restoredArtProject,
    openDocViewer,
    closeDocViewer,
    gdd,
    reports,
    reportListStatus,
    loadReports,
    reportPreview,
    openReport,
    artImages,
    activeProject,
    projects,
    setActiveProject,
    setArtStudioOpen,
    removeArt,
    attachArtToGdd,
    publishNotionStyled,
  } = useVE();
  const reference = reportPreview?.agent === "art" ? reportPreview.assetReview : undefined;
  const assetTarget = { project: activeProject, id: reference?.id };
  const comparison = reportPreview?.agent === "art" ? reportPreview.assetComparison : undefined;
  const reportAsset = reference ?? comparison;
  const [attached, setAttached] = useState<number[]>([]);
  const [releaseStore, setReleaseStore] = useState<"steam" | MobileStore>("steam");
  // 노션 발행 — 아키비스트(📚)가 GDD·보고서를 오너 노션에 레퍼런스 디자인으로 발행
  const [notion, setNotion] = useState<NotionStatus | null>(null);
  const [publishing, setPublishing] = useState(false);
  // 노션 편집실 — 링크를 주면 읽고 분석해 요구대로 수정
  const [notionStudio, setNotionStudio] = useState(false);
  // 보고서함 필터 — 명세서(아트·개발·규칙)와 회의록을 따로 본다
  const [repFilter, setRepFilter] = useState<"all" | "spec" | "minutes">("all");
  const [reportSearch, setReportSearch] = useState("");
  const [searchBody, setSearchBody] = useState(false);
  const [bodyRetry, setBodyRetry] = useState(0);
  const searchedReference = parseReportReference(reportSearch);
  const showReport = !searchedReference || (searchedReference.project === activeProject && searchedReference.number === String(reportPreview?.ts));
  const bodyQuery = tab === "reports" && searchBody && !searchedReference ? reportSearch.trim() : "";
  const [bodyResult, setBodyResult] = useState<{project:string; query:string; rows:ReportInfo[] | null} | null>(null);
  useEffect(() => {
    setBodyResult(null);
    if (!bodyQuery || !activeProject) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      let rows:ReportInfo[] | null = null;
      try { rows = await listReports(activeProject, bodyQuery, controller.signal); } catch {}
      if (!controller.signal.aborted) setBodyResult({project:activeProject, query:bodyQuery, rows});
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [bodyQuery, activeProject, reports, bodyRetry]);
  const match = bodyResult?.project === activeProject && bodyResult.query === bodyQuery ? bodyResult : null;
  type Selection = {project: string; ts: number; title: string; failed: boolean};
  const [selection, setSelection] = useState<Selection | null>(null);
  const selectionRequest = useRef(0);
  useEffect(() => () => { selectionRequest.current++; }, []);
  const pendingReport = selection?.project === activeProject && !reportPreview ? selection : null;
  async function selectReport(ts: number, title: string, project = activeProject) {
    const request = ++selectionRequest.current;
    const attempt = {project, ts, title, failed: false};
    useVE.getState().closeReportPreview();
    setSelection(attempt);
    try {
      if (activeProject !== project) {
        await setActiveProject(project);
        if (request !== selectionRequest.current || useVE.getState().activeProject !== project || useVE.getState().docViewer !== "reports") return;
      }
      await openReport(ts);
      setSelection(current => current === attempt ? null : current);
    } catch {
      setSelection(current => current === attempt ? {...attempt, failed: true} : current);
    }
  }
  const visibleReports = (bodyQuery ? match?.rows ?? [] : reports).filter(report =>
    (searchedReference || repFilter === "all" || reportKind(report) === repFilter) && (bodyQuery || reportMatches(report, reportSearch, AGENT_MAP[report.agent]?.name, activeProject)));
  useEffect(() => {
    if (tab === "gdd" || tab === "reports") void getNotionStatus().then(setNotion).catch(() => setNotion(null));
  }, [tab]);

  const onNotionSetup = async () => {
    const token = await uiPrompt("노션 연동 ① 통합 토큰", {
      message:
        "notion.so/my-integrations 에서 내부 통합(Internal Integration)을 만들고 토큰(ntn_…)을 붙여넣으세요.\n토큰은 이 PC의 config/notion.json에만 저장됩니다 (커밋 제외).",
      placeholder: "ntn_…",
      sensitive: true,
    });
    if (!token?.trim()) return;
    const parentUrl = await uiPrompt("노션 연동 ② 부모 페이지", {
      message: "발행 위치가 될 노션 페이지의 링크를 붙여넣으세요.\n⚠️ 그 페이지의 ⋯ 메뉴 → 연결(Connections)에서 방금 만든 통합을 추가해야 접근할 수 있습니다.",
      placeholder: "https://www.notion.so/…",
    });
    if (!parentUrl?.trim()) return;
    try {
      const pageTitle = await setupNotion(token.trim(), parentUrl.trim());
      setNotion(await getNotionStatus());
      void uiAlert("📚 노션 연동 완료", `부모 페이지: "${pageTitle}"\n이제 회의·보고서가 끝날 때마다 90초 뒤 자동 발행됩니다. 지금 바로 발행하려면 📚 버튼을 다시 누르세요.`);
    } catch (e: any) {
      void uiAlert("연동 실패", String(e?.message ?? e));
    }
  };

  const onNotionPublish = async () => {
    if (!activeProject || publishing) return;
    // 발행 방식 선택 — ✨ 다듬어 발행(섹션당 LLM 1회, GDD 원본 불변) vs 그대로 발행
    const filledCount =
      (gdd.match(/^## /gm)?.length ?? 0) - (gdd.match(/아직 작성되지 않음/g)?.length ?? 0);
    const polish = await uiConfirm("📚 노션 발행", {
      message: `✨ 다듬어 발행 — 아키비스트가 채워진 섹션(약 ${Math.max(filledCount, 0)}개)을 오너 스타일(숫자 소제목 · 볼드 리드 · 개조식 · 표)로 재포맷한 뒤 발행합니다. 섹션당 LLM 1회, 몇 분 소요. GDD 원본은 그대로 둡니다.\n\n그대로 발행 — 지금 GDD를 즉시 발행합니다.`,
      confirmLabel: "✨ 다듬어 발행",
      cancelLabel: "그대로 발행",
    });
    setPublishing(true);
    try {
      const url = polish ? await publishNotionStyled() : await publishNotion(activeProject);
      setNotion(await getNotionStatus());
      const open = await uiConfirm("📚 노션 발행 완료", {
        message: `${polish ? "아키비스트가 다듬은 " : ""}허브 페이지(개요 표 + 섹션별 기획서 + 보고서함)로 발행했습니다. 노션에서 열어볼까요?`,
        confirmLabel: "🔗 노션에서 열기",
      });
      if (open) window.open(url, "_blank", "noopener");
    } catch (e: any) {
      void uiAlert("발행 실패", String(e?.message ?? e));
    } finally {
      setPublishing(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDocViewer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDocViewer]);

  // GDD 섹션 목차 (## 헤딩)
  const sections = useMemo(() => {
    const out: { title: string; raw: string }[] = [];
    const re = /^##\s+(.+)$/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(gdd)) !== null) out.push({ title: m[1].trim(), raw: m[0] });
    return out;
  }, [gdd]);

  const scrollToSection = (title: string) => {
    const body = document.querySelector(".doc-body");
    if (!body) return;
    for (const h of body.querySelectorAll("h2")) {
      if (h.textContent?.trim() === title) {
        h.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
    }
  };

  if (!tab) return null;

  return (
    <div className="doc-viewer" onClick={(e) => e.target === e.currentTarget && closeDocViewer()}>
      <div className="doc-window" aria-label={tab==="reports"?"보고서함":tab==="art"?"아트 보관함":"프로젝트 문서"}>
        <div className="doc-head">
          <div className="doc-tabs">
            <button className={`doc-tab ${tab === "gdd" ? "on" : ""}`} onClick={() => openDocViewer("gdd")}>
              📄 마스터 GDD
            </button>
            <button className={`doc-tab ${tab === "reports" ? "on" : ""}`} onClick={() => openDocViewer("reports")}>
              📋 보고서함 {reports.length > 0 ? `(${reports.length})` : ""}
            </button>
            <button className={`doc-tab ${tab === "playtests" ? "on" : ""}`} onClick={() => openDocViewer("playtests")}>플레이테스트</button>
            <button className={`doc-tab ${tab === "steam" ? "on" : ""}`} onClick={() => openDocViewer("steam")}>출시 보좌</button>
            <button className={`doc-tab ${tab === "art" ? "on" : ""}`} onClick={() => openDocViewer("art")}>
              🖼️ 아트 보관함 {artImages.length > 0 ? `(${artImages.length})` : ""}
            </button>
          </div>
          {(tab === "gdd" || tab === "reports") && (
            <button
              className="btn small"
              disabled={publishing}
              onClick={() => void (notion?.configured ? onNotionPublish() : onNotionSetup())}
              title={
                notion?.configured
                  ? `노션 아키비스트가 GDD·보고서를 발행합니다 (자동 발행 ${notion.auto ? "켜짐" : "꺼짐"}${notion.last[activeProject]?.ts ? ` · 마지막 ${new Date(notion.last[activeProject]!.ts).toLocaleTimeString("ko-KR", { hour12: false })}` : ""})`
                  : "노션 워크스페이스와 연동합니다 (통합 토큰 + 부모 페이지)"
              }
            >
              {publishing ? "📚 발행 중…" : notion?.configured ? "📚 노션 발행" : "📚 노션 연동"}
            </button>
          )}
          {(tab === "gdd" || tab === "reports") && notion?.configured && (
            <button
              className="btn small"
              onClick={() => setNotionStudio(true)}
              title="노션 편집실 — 페이지 링크를 주면 아키비스트가 읽고 분석해, 요구대로 고쳐서 반영합니다"
            >
              ✏️ 노션 편집실
            </button>
          )}
          {tab === "reports" && reportPreview && showReport && (
            <button className="btn small" onClick={() => downloadReport(reportPreview)}>
              ⬇️ .md 다운로드
            </button>
          )}
          {tab === "art" && (
            <button className="btn small primary" onClick={() => setArtStudioOpen(true)}>
              🖌️ 새 컨셉 아트
            </button>
          )}
          <button className="btn small" onClick={closeDocViewer} title="닫기 (Esc)">
            ✕ 닫기
          </button>
        </div>

        {tab === "gdd" && (
          <div className="doc-split">
            <div className="doc-nav">
              <div className="doc-nav-title dim">목차</div>
              {sections.length === 0 && <div className="dim" style={{ padding: "6px 10px" }}>섹션이 없습니다.</div>}
              {sections.map((s, i) => (
                <button key={i} className="doc-nav-item" onClick={() => scrollToSection(s.title)} title={s.title}>
                  {s.title}
                </button>
              ))}
            </div>
            <div className="doc-body">
              <div className="doc-readable">
                <Markdown text={gdd || "_GDD가 비어 있습니다._"} />
              </div>
            </div>
          </div>
        )}

        {tab === "reports" && (
          <div className="doc-split">
            <div className="doc-list">
              <label>보고서 검색<input className="onb-key" type="search" value={reportSearch}
                placeholder={searchBody ? "본문에 포함된 단어" : "제목·번호·에셋·버전·담당자"} onChange={event => setReportSearch(event.target.value)} /></label>
              <label><input type="checkbox" checked={searchBody} onChange={event=>setSearchBody(event.target.checked)} />본문에서 검색</label>
              <div style={{ display: "flex", gap: 4, padding: "6px 8px" }}>
                <button className={`btn tiny ${repFilter === "all" ? "primary" : ""}`} onClick={() => setRepFilter("all")}>
                  전체 ({reports.length})
                </button>
                <button
                  className={`btn tiny ${repFilter === "spec" ? "primary" : ""}`}
                  onClick={() => setRepFilter("spec")}
                  title="아트 명세서·개발 명세서·개발 규칙 등 정식 명세 문서만 봅니다 — 노션에도 별도 '📐 명세서' 칸으로 발행"
                >
                  📐 명세서 ({reports.filter((r) => reportKind(r) === "spec").length})
                </button>
                <button
                  className={`btn tiny ${repFilter === "minutes" ? "primary" : ""}`}
                  onClick={() => setRepFilter("minutes")}
                  title="회의가 끝날 때마다 자동 저장되는 회의록만 봅니다 — 지시·검토·QA 근거와 도출 과정 포함"
                >
                  📋 회의록 ({reports.filter((r) => reportKind(r) === "minutes").length})
                </button>
              </div>
              {reportListStatus === "error" && <div role="status">
                <p>보고서 목록을 불러오지 못했습니다.{reports.length > 0 && " 마지막으로 확인한 목록을 표시합니다."}</p>
                <button className="btn small" onClick={() => void loadReports()}>보고서 목록 다시 불러오기</button>
              </div>}
              {reports.length === 0 && reportListStatus === "loading" && <p role="status">보고서 목록을 불러오는 중…</p>}
              {reports.length === 0 && reportListStatus === "ready" && (
                <div className="dim" style={{ padding: 12 }}>
                  아직 보고서가 없습니다.
                  <br />
                  에이전트 1:1 대화의 <b>📋 보고서</b> 버튼으로 요청해 보세요.
                </div>
              )}
              {searchedReference && searchedReference.project !== activeProject ? <div role="status"><p>이 보고서는 다른 프로젝트에 있습니다. 프로젝트 ID · {searchedReference.project}</p>
                {projects.some(project=>project.id===searchedReference.project)
                  ? <button className="btn small" onClick={()=>void selectReport(Number(searchedReference.number), "보고서 " + searchedReference.number, searchedReference.project)}>해당 프로젝트로 전환해 보고서 열기</button>
                  : <p>현재 작업 프로젝트 목록에서 이 ID를 찾을 수 없습니다.</p>}</div>
                : bodyQuery && !match ? <p role="status">보고서 본문을 검색하는 중…</p>
                : bodyQuery && match?.rows === null ? <p role="status">본문 검색에 실패했습니다. <button className="btn tiny" onClick={()=>setBodyRetry(value=>value+1)}>다시 시도</button></p>
                : reports.length > 0 && !visibleReports.length && <p role="status">검색어나 분류에 맞는 보고서가 없습니다.</p>}
              {visibleReports.map((r) => {
                const a = AGENT_MAP[r.agent];
                const ref = r.assetReview ?? r.assetComparison;
                return (
                  <button
                    key={r.ts}
                    aria-pressed={(reportPreview?.ts ?? pendingReport?.ts) === r.ts}
                    className={`doc-list-item ${(reportPreview?.ts ?? pendingReport?.ts) === r.ts ? "active" : ""}`}
                    onClick={() => void selectReport(r.ts, r.title)}
                  >
                    <span className="doc-item-title">
                      {a?.emoji ?? "📋"} {r.title}
                      {ref && <small className="dim"> · {ref.id} · 대장 v{ref.revision}</small>}
                    </span>
                    <span className="dim">
                      {a?.name ?? r.agent} ·{" "}
                      {new Date(r.ts).toLocaleString("ko-KR", {
                        month: "numeric",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: false,
                      })}{" "}
                      · {(r.size / 1000).toFixed(1)}천자
                    </span>
                    {bodyQuery && r.excerpt && <span className="text-sm break-words">{r.excerpt}</span>}
                  </button>
                );
              })}
            </div>
            <div className="doc-body">
              {reportPreview && showReport ? (
                <div className="doc-readable">
                  <ReportReference key={JSON.stringify([activeProject, reportPreview.ts])} project={activeProject} ts={reportPreview.ts}/>
                  {reportAsset && validAssetTarget({project: activeProject, id: reportAsset.id}) &&
                    Number.isSafeInteger(reportAsset.revision) && reportAsset.revision > 0 &&
                    <ReportAssetRevision key={JSON.stringify([activeProject, reportAsset.id, reportPreview.ts])}
                      project={activeProject} id={reportAsset.id} revision={reportAsset.revision} />}
                  {comparison && ([["측정한 수정 전 시안 열기", comparison.beforeId], ["측정한 수정 후 시안 열기", comparison.afterId]] as const).map(([label, imageVersion]) => {
                    const target = { project: activeProject, id: comparison.id, imageVersion };
                    return imageVersion && validAssetTarget(target) && <button type="button" key={label} className="btn small"
                      onClick={() => openAssetResult(target.project, target.id, { imageVersion })}>{label}</button>;
                  })}
                  {reference && Number.isSafeInteger(reference.revision) && reference.revision > 0 && validAssetTarget(assetTarget) && (
                    <div>
                      <p>본문의 승인 상태는 보고서를 저장한 시점의 기록입니다.</p>
                      {reference.approvedCandidateId && validAssetTarget({ ...assetTarget, imageVersion: reference.approvedCandidateId }) && (
                        <button type="button" className="btn small" onClick={() => openAssetResult(assetTarget.project, assetTarget.id, { imageVersion: reference.approvedCandidateId! })}>보고서 작성 당시 승인 시안 열기</button>
                      )}{" "}
                      <button type="button" className="btn small" onClick={() => openAssetResult(assetTarget.project, assetTarget.id)}>현재 에셋 대장 열기</button>
                    </div>
                  )}
                  <ReportVerifyFlow ts={reportPreview.ts} agentId={reportPreview.agent} />
                  <Markdown text={reportPreview.markdown} />
                </div>
              ) : pendingReport ? (
                <div role="status">
                  <p>{pendingReport.title} · {pendingReport.failed ? "본문을 불러오지 못했습니다." : "본문을 불러오는 중…"}</p>
                  {pendingReport.failed && <button className="btn small" onClick={() => void selectReport(pendingReport.ts, pendingReport.title)}>보고서 본문 다시 불러오기</button>}
                </div>
              ) : (
                <div className="empty-hint">왼쪽 목록에서 보고서를 선택하세요.</div>
              )}
            </div>
          </div>
        )}

        {tab === "playtests" && <PlaytestReports key={activeProject} project={activeProject} />}
        {tab === "steam" && <>
          <nav className="doc-head" aria-label="출시 대상">
            {(["steam", "play", "ios"] as const).map(store => <button key={store} className={`btn small ${releaseStore === store ? "primary" : ""}`}
              aria-pressed={releaseStore === store} onClick={() => setReleaseStore(store)}>{store === "steam" ? "Steam · Windows" : MOBILE_STORES[store]}</button>)}
          </nav>
          {releaseStore === "steam" ? <SteamReleasePanel key={activeProject} project={activeProject} onOpenPlaytests={() => openDocViewer("playtests")} />
            : <MobileReleasePanel key={activeProject + releaseStore} project={activeProject} store={releaseStore} />}
        </>}

        {tab === "art" && (
          <div className="doc-body art-archive">
            <AssetArchive key={JSON.stringify([activeProject,restoredArtProject])} initialRestoredOnly={activeProject === restoredArtProject} project={activeProject} projects={projects} />
            <OfficeModelDownload />
            {artImages.length === 0 ? (
              <div className="empty-hint">
                아직 보관된 컨셉 아트가 없습니다.
                <br />
                <b>🖌️ 새 컨셉 아트</b>를 눌러 아트 인턴(로컬 Stable Diffusion)에게 요청하세요.
                <br />
                생성된 아트는 프로젝트별로 이곳에 저장됩니다.
              </div>
            ) : (
              <div className="art-grid">
                {artImages.map((img) => (
                  <figure key={img.ts} className="art-card">
                    <a href={artFileUrl(activeProject, img.ts)} target="_blank" rel="noreferrer" title={img.prompt}>
                      <img src={artFileUrl(activeProject, img.ts)} alt={img.request ?? img.prompt} loading="lazy" />
                    </a>
                    <figcaption>
                      <span className="art-caption" title={`프롬프트: ${img.prompt}`}>
                        {img.provider && (
                          <span className={`art-prov-badge ${img.provider}`}>
                            {img.provider === "nvidia" ? "☁️ NVIDIA" : "🖥️ 로컬"}
                          </span>
                        )}
                        {img.request || img.prompt.slice(0, 60)}
                      </span>
                      <div className="art-card-actions">
                        <button
                          className="btn tiny"
                          disabled={attached.includes(img.ts)}
                          onClick={() => void attachArtToGdd(img.ts).then(() => setAttached((a) => [...a, img.ts]))}
                          title='GDD "8. 아트" 섹션에 이미지로 삽입'
                        >
                          {attached.includes(img.ts) ? "✓ 삽입됨" : "📌 GDD"}
                        </button>
                        <button
                          className="btn tiny"
                          onClick={() => {
                            void uiConfirm("이 컨셉 아트를 삭제할까요?", {
                              message: "휴지통(.trash)으로 이동합니다.",
                              confirmLabel: "🗑 삭제",
                              danger: true,
                            }).then((ok) => ok && void removeArt(img.ts));
                          }}
                        >
                          🗑
                        </button>
                      </div>
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {notionStudio && <NotionStudio onClose={() => setNotionStudio(false)} />}
    </div>
  );
}
