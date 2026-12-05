import { useEffect, useState } from "react";
import type { GameSkillRow } from "../../shared/game-skills";
import type { McpServerStatus } from "../lib/mcp";
import { CueTimingPanel } from "./CueTimingPanel";

const connectorLabels: Record<McpServerStatus["status"], string> = {
  ready: "도구 목록 연결됨", connecting: "연결 중", error: "연결 오류", disabled: "꺼짐", pending: "연결 대기",
};

export function GameSkillsPanel({ project, servers, loadingServers }: {
  project: string; servers: McpServerStatus[]; loadingServers: boolean;
}) {
  const url = "/api/game-skills?" + new URLSearchParams({ project });
  const [rows, setRows] = useState<GameSkillRow[]>([]);
  const [chosen, setChosen] = useState("vfx-frame-review");
  const [evidenceId, setEvidenceId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch(url, { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "제작 스킬을 읽지 못했습니다.");
      setRows(data.rows);
    }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [url, refresh]);

  const row = rows.find(entry => entry.id === chosen) ?? rows[0];
  const connector = row?.adapterCode ? servers.find(server => server.id === row.adapterCode) : undefined;
  const attach = async () => {
    if (!row || !evidenceId) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skillId: row.id, evidenceId }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "증거를 연결하지 못했습니다.");
      setRows(data.rows);
      setMessage(data.duplicate ? "같은 스킬 판본에 이미 연결한 증거입니다." : "스킬 기록에 증거를 연결했습니다.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "증거를 연결하지 못했습니다."); }
    finally { setSaving(false); }
  };

  return <section className="mcp-server" aria-label="게임 제작 스킬 카탈로그">
    <div className="mcp-server-head">
      <strong>게임 제작 스킬</strong>
      <button type="button" className="btn small" disabled={loading || saving} onClick={() => { setMessage(""); setRefresh(value => value + 1); }}>자료 새로고침</button>
    </div>
    <div className="mcp-tool space-y-3">
      {loading && <p role="status">제작 스킬 자료를 읽고 있습니다.</p>}
      {error && <p className="mcp-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {row && <>
        <label className="grid gap-1">스킬 선택
          <select className="model-select" value={row.id} disabled={saving} onChange={event => { setChosen(event.target.value); setEvidenceId(""); setMessage(""); setError(""); }}>
            {rows.map(entry => <option key={entry.id} value={entry.id}>{entry.group} · {entry.name}</option>)}
          </select>
        </label>
        <div>
          <strong>{row.mode === "integrated" ? "앱에서 증거 연결 가능" : "설계 단계"}</strong>
          <p>{row.baseline} · 스킬 판본 {row.version}</p>
          <p className="dim">{row.availability}</p>
          {row.adapterCode && <p>MCP 상태 {loadingServers ? "확인 중" : connector ? connectorLabels[connector.status] : "목록에 없음"}</p>}
          {row.requiredTools && !loadingServers && connector?.status === "ready" && <ul aria-label="테스트·캡처 도구 연결 상태">
            {row.requiredTools.map(name => <li key={name}><code>{name}</code> · {connector.tools.some(tool => tool.name === name) ? "도구 목록에서 확인" : "도구 목록에 없음"}</li>)}
          </ul>}
          <p>담당 {row.owner}</p>
        </div>
        {([["입력", row.inputs], ["납품", row.deliverables], ["확인 항목", row.checks]] as const).map(([title, values]) =>
          <div key={title}><strong>{title}</strong><ul>{values.map(value => <li key={value}>{value}</li>)}</ul></div>)}
        <p>사용권 · {row.license}</p>
        {row.sources.length > 0 && <ul className="flex flex-wrap gap-2" aria-label="공식 자료">
          {row.sources.map((source, index) => <li key={source}><a className="btn small" href={source} target="_blank" rel="noreferrer">공식 자료 {index + 1}</a></li>)}
        </ul>}
        <a className="btn small" href={`${url}&brief=${row.id}`} download>작업 지시문 Markdown 다운로드</a>
        {row.id === "vfx-frame-review" && <CueTimingPanel url={url} />}
        {row.evidenceKind && <div className="grid gap-2">
          <label className="grid gap-1">프로젝트 증거 선택
            <select className="model-select" value={evidenceId} disabled={loading || saving || row.sourcesAvailable.length === 0} onChange={event => setEvidenceId(event.target.value)}>
              <option value="">{row.sourcesAvailable.length ? "증거를 선택하세요" : "이 프로젝트에 연결 가능한 증거가 없습니다"}</option>
              {row.sourcesAvailable.map(source => <option key={source.id} value={source.id}>{source.label}</option>)}
            </select>
          </label>
          <button type="button" className="btn small primary justify-self-start" disabled={!evidenceId || saving || loading} onClick={() => void attach()}>{saving ? "파일 대조 중…" : "증거 연결"}</button>
          {row.proofs.length === 0 ? <p className="dim">연결한 증거가 없습니다.</p> : row.proofs.map(proof =>
            <details key={`${proof.versionKey}-${proof.source.id}-${proof.at}`}>
              <summary>{proof.source.label} · {proof.linked ? "자료 연결됨" : "이전 자료"} · {proof.currentRecipe ? "현재 스킬 판본" : "이전 스킬 판본"}</summary>
              <p>{new Date(proof.at).toLocaleString("ko-KR")}</p>
              {proof.source.frameContext && <p>{proof.source.frameContext}</p>}
              <ul>{proof.source.fingerprints.map(item => <li key={item.label}>{item.label} <code className="deliver-path">{item.value}</code></li>)}</ul>
              {proof.source.href && <a className="btn small" href={proof.source.href} target="_blank" rel="noreferrer">{row.evidenceKind === "windows" ? "Windows ZIP 내려받기" : "A/B 원본 보고서 열기"}</a>}
              {proof.linked && proof.source.kind === "frames" && proof.source.assetId &&
                [["A", "기준 A"], ["B", "리터치 B"], ["restored", "원복 A"]].map(([view, label]) =>
                  <a key={view} className="btn small" target="_blank" rel="noreferrer"
                    href={"/api/asset-pipeline?" + new URLSearchParams({ project, id: proof.source.assetId!, build: proof.source.reference, view })}>
                    {label} 캡처 열기</a>)}
            </details>)}
        </div>}
      </>}
    </div>
  </section>;
}
