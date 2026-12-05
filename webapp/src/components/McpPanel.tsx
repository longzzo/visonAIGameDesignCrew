import { useEffect, useState } from "react";
import { fetchMcp, reconnectMcp, callMcpTool, getUnityDir, saveUnityDir, recoverMcp, type McpServerStatus, type McpRecovery } from "../lib/mcp";

/**
 * MCP 허브 패널 — config/mcp.json에 등록된 도구 서버의 연결 상태와 도구 목록을 보여주고,
 * 도구를 직접 실행해볼 수 있다 (개발팀 에이전트가 v2.1b부터 이 도구들을 함수호출로 사용).
 */
import { AGENT_MAP } from "../lib/agents";
import { useVE } from "../store";
import { BuildWorkerPanel } from "./BuildWorkerPanel";
import { GameSkillsPanel } from "./GameSkillsPanel";

export function McpPanel({ onClose }: { onClose: () => void }) {
  const activeProject = useVE(state => state.activeProject);
  const [showWorkers, setShowWorkers] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [servers, setServers] = useState<McpServerStatus[]>([]);
  const [assignments, setAssignments] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [tryTool, setTryTool] = useState<{ server: string; name: string } | null>(null);
  const [argText, setArgText] = useState("{}");
  const [result, setResult] = useState<string>("");
  const [running, setRunning] = useState(false);
  const [unityDir, setUnityDir] = useState("");
  const [unitySaved, setUnitySaved] = useState<string | null>(null);
  const [unityBusy, setUnityBusy] = useState(false);
  const [recovery, setRecovery] = useState<McpRecovery[]>([]);
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const [recovering, setRecovering] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [noticeOk, setNoticeOk] = useState(false);

  const load = async () => {
    setBusy(true);
    const { servers, assignments, recovery, error } = await fetchMcp();
    setServers(servers);
    setRecovery(recovery ?? []);
    if (error) { setNoticeOk(false); setNotice(error); }
    setAssignments(assignments ?? {});
    const ud = await getUnityDir();
    setUnitySaved(ud);
    setUnityDir(ud ?? "");
    setBusy(false);
  };

  const connectUnity = async () => {
    setUnityBusy(true);
    try {
      const { dir, exists } = await saveUnityDir(unityDir.trim());
      setUnitySaved(dir || null);
      if (dir && !exists) alert("경로를 저장했지만 폴더가 존재하지 않습니다. 경로를 확인하세요.");
      await load();
    } catch (e: any) {
      alert("저장 실패: " + String(e?.message ?? e));
    }
    setUnityBusy(false);
  };
  useEffect(() => {
    void load();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doReconnect = async () => {
    setBusy(true);
    try {
      setServers(await reconnectMcp());
    } catch (error: any) {
      setNoticeOk(false);
      setNotice(String(error?.message ?? error));
      await load();
    }
    setBusy(false);
  };
  const recover = async (record: McpRecovery) => {
    if (!confirmed[record.token] || !record.canRecover) return;
    setRecovering(record.token); setNotice(""); setNoticeOk(false);
    try {
      await recoverMcp(record);
      setConfirmed(current => ({ ...current, [record.token]: false }));
      await load();
      setNoticeOk(true);
      setNotice("실행 잠금을 복구했습니다. 변경 파일을 확인한 뒤 필요한 작업을 직접 시작하세요. 자동 재실행하지 않았습니다.");
    } catch (error: any) { setNotice(String(error?.message ?? error)); }
    finally { setRecovering(null); }
  };

  const runTool = async () => {
    if (!tryTool) return;
    setRunning(true);
    setResult("");
    try {
      const args = JSON.parse(argText || "{}");
      const out = await callMcpTool(tryTool.server, tryTool.name, args);
      setResult((out.isError ? "⚠️ (오류) " : "") + out.text);
    } catch (e: any) {
      setResult("⚠️ " + String(e?.message ?? e));
    }
    setRunning(false);
  };

  const dot = (s: McpServerStatus["status"]) =>
    s === "ready" ? "🟢" : s === "connecting" || s === "pending" ? "🟡" : s === "error" ? "🔴" : "⚪";
  const totalTools = servers.reduce((n, s) => n + (s.status === "ready" ? s.tools.length : 0), 0);

  return (
    <div className="doc-viewer" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="doc-window mcp-panel" role="dialog" aria-modal="true" aria-label="MCP 허브">
        <div className="doc-head">
          <div className="head-meta">
            <div className="head-name">🔌 MCP 허브 — 에이전트 도구 서버</div>
            <div className="head-role dim">
              config/mcp.json에 등록한 MCP 서버 · 연결된 도구 {totalTools}개 · 개발팀이 이 도구로 실제 파일·git·빌드에 관여합니다
            </div>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button className="btn small" onClick={() => void load()} disabled={busy}>상태 새로고침</button>
            <button className="btn small" onClick={() => void doReconnect()} disabled={busy}>
              {busy ? "…" : "🔄 재연결"}
            </button>
            <button className="btn small" onClick={onClose} title="닫기 (Esc)">
              ✕ 닫기
            </button>
          </div>
        </div>

        <div className="mcp-unity">
          <div className="mcp-unity-title">🎮 기존 유니티 프로젝트 리뷰</div>
          <div className="mcp-unity-desc dim">
            이미 진행 중이거나 완성된 유니티 프로젝트의 폴더 경로를 등록하면, 개발팀이 실제 파일을 읽고 리뷰·보완점을 뽑습니다.
            등록 후 사무실 <b>2F 개발팀 → 🎮 유니티 프로젝트 리뷰</b>에서 시작하세요.
          </div>
          <div className="mcp-unity-row">
            <input
              value={unityDir}
              onChange={(e) => setUnityDir(e.target.value)}
              placeholder="예: D:\MyGame  (유니티 프로젝트 루트 — Assets 폴더가 있는 곳)"
              spellCheck={false}
            />
            <button className="btn small primary" onClick={() => void connectUnity()} disabled={unityBusy}>
              {unityBusy ? "저장 중…" : "경로 저장"}
            </button>
          </div>
          {unitySaved && <p>저장된 프로젝트 경로 · {unitySaved}<br />이 폴더의 Editor 실행 여부는 Unity 작업을 시작할 때 확인합니다.</p>}
        </div>

        <div className="mcp-body">
          <button type="button" className="btn small" aria-expanded={showWorkers}
            onClick={() => setShowWorkers(open => !open)}>Windows 작업 PC</button>
          <button type="button" className="btn small" aria-expanded={showSkills}
            onClick={() => setShowSkills(open => !open)}>게임 제작 스킬</button>
          {showWorkers && <BuildWorkerPanel key={activeProject} project={activeProject} />}
          {showSkills && <GameSkillsPanel key={activeProject} project={activeProject} servers={servers} loadingServers={busy} />}
          {notice && <p className={noticeOk ? "mcp-tool" : "mcp-error"} role="status">{notice}</p>}
          {recovery.map(record => <section key={record.token} className="mcp-server">
            <div className="mcp-server-head"><b>외부 작업 종료 확인 필요</b></div>
            <div className="mcp-tool">
              <p>{record.server} · {record.tool} · {new Date(record.startedAt).toLocaleString("ko-KR")}</p>
              <p className="break-all">{record.workdir}</p>
              <p className="dim">응답이 끊겨 실제 종료를 확인하지 못했습니다. MCP 서버·Unity에서 해당 작업 종료와 변경 파일을 확인하세요. 재연결만으로 잠금이 해제되지 않습니다.</p>
              {!record.canRecover ? <p>앱의 실행 처리가 아직 끝나지 않았습니다. 상태를 새로고침하세요.</p> : <>
                <label><input type="checkbox" checked={!!confirmed[record.token]} onChange={event => setConfirmed(current => ({ ...current, [record.token]: event.target.checked }))} /> 해당 외부 작업의 종료를 직접 확인했습니다.</label>
                <div className="mcp-tool-name"><button className="btn small" disabled={!confirmed[record.token] || !!recovering || busy} onClick={() => void recover(record)}>
                  {recovering === record.token ? "복구 중…" : "확인한 작업 잠금 복구"}
                </button></div>
              </>}
            </div>
          </section>)}
          {servers.length === 0 && !busy && (
            <div className="empty-hint">
              등록된 MCP 서버가 없습니다. <code>config/mcp.json</code>의 서버를 <code>enabled: true</code>로 바꾸고 🔄 재연결을 누르세요.
            </div>
          )}
          {servers.map((s) => (
            <div key={s.id} className={`mcp-server st-${s.status}`}>
              <div className="mcp-server-head" onClick={() => setExpanded(expanded === s.id ? null : s.id)}>
                <span>{dot(s.status)}</span>
                <b>{s.label}</b>
                <span className="dim">
                  {s.status === "ready"
                    ? `도구 ${s.tools.length}개${s.hiddenTools ? ` · 🔒 ${s.hiddenTools}개 차단` : ""}`
                    : s.status === "disabled"
                      ? "비활성 (config에서 enabled:true)"
                      : s.status === "error"
                        ? "연결 실패"
                        : "연결 중…"}
                </span>
                {s.status === "ready" && s.tools.length > 0 && <span className="mcp-caret">{expanded === s.id ? "▾" : "▸"}</span>}
              </div>
              {assignments[s.id]?.length > 0 && (
                <div className="mcp-assign">
                  담당:{" "}
                  {assignments[s.id].map((aid) => (
                    <span key={aid} className="mcp-assign-tag">
                      {AGENT_MAP[aid]?.emoji} {AGENT_MAP[aid]?.name ?? aid}
                    </span>
                  ))}
                </div>
              )}
              {s.error && <div className="mcp-error">{s.error}</div>}
              {expanded === s.id && s.status === "ready" &&
                s.tools.map((t) => (
                  <div key={t.name} className="mcp-tool">
                    <div className="mcp-tool-name">
                      <code>{t.name}</code>
                      <button
                        className="btn tiny"
                        onClick={() => {
                          setTryTool({ server: s.id, name: t.name });
                          setArgText("{}");
                          setResult("");
                        }}
                      >
                        ▶ 실행
                      </button>
                    </div>
                    {t.description && <div className="mcp-tool-desc dim">{t.description}</div>}
                  </div>
                ))}
            </div>
          ))}
        </div>

        {tryTool && (
          <div className="mcp-try">
            <div className="mcp-try-head">
              <b>▶ {tryTool.server} · {tryTool.name}</b>
              <button className="btn tiny" onClick={() => setTryTool(null)}>
                닫기
              </button>
            </div>
            <textarea
              value={argText}
              onChange={(e) => setArgText(e.target.value)}
              placeholder='{"path": "README.md"}'
              rows={3}
              spellCheck={false}
            />
            <button className="btn small primary" onClick={() => void runTool()} disabled={running}>
              {running ? "실행 중…" : "실행"}
            </button>
            {result && <pre className="mcp-result">{result}</pre>}
          </div>
        )}
      </div>
    </div>
  );
}
