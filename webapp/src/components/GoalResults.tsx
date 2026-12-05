import { useEffect, useRef, useState } from "react";
import type { GoalRecord } from "../../server/goal-store.mjs";
import type { buildGoalReport } from "../../server/goal-report.mjs";
import { Markdown } from "./Markdown";
import { GoalSupervisorEvidence } from "./GoalSupervisorEvidence";
import { GoalChangeJournal } from "./GoalChangeJournal";

function download(content: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a"); link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function GoalResults({ goal, recheck, setRecheck }: {
  goal: GoalRecord;
  recheck: GoalRecord["supervisor"];
  setRecheck: (value: GoalRecord["supervisor"]) => void;
}) {
  const [report, setReport] = useState<ReturnType<typeof buildGoalReport> | null>(null);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<{ kind: string; title: string; content: string; filename: string; verified: boolean; currentSha256?: string } | null>(null);
  const [visual, setVisual] = useState<{ base64: string; capturedAt: number } | null>(null);
  const [note, setNote] = useState<{ content: string; unchanged: boolean } | null>(null);
  const [noteMessage, setNoteMessage] = useState("");
  const [downloadableNote, setDownloadableNote] = useState<{ filename: string; content: string } | null>(null);
  const [notePath, setNotePath] = useState("");
  const [busy, setBusy] = useState(false);
  const epoch = useRef(0);
  const openedRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (opened) openedRef.current?.focus(); }, [opened]);
  const url = `/api/goals?project=${encodeURIComponent(goal.project)}&id=${encodeURIComponent(goal.id)}`;
  useEffect(() => {
    const at = ++epoch.current, controller = new AbortController();
    setDownloadableNote(null); setNote(null); setNoteMessage(""); setNotePath(""); setRecheck(undefined); setReport(null); setError(""); setOpened(null); setVisual(null); setBusy(false);
    void fetch(`${url}&report=1`, { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "결과 보고서 조회 실패");
      if (data.report.summary.id !== goal.id || data.report.summary.project !== goal.project) throw new Error("보고서의 프로젝트·목표가 다릅니다.");
      if (data.report.summary.revision !== goal.revision) throw new Error("보고서 버전이 변경됐습니다. 갱신된 목표에서 다시 확인하세요.");
      if (at === epoch.current) setReport(data.report);
    }).catch(error => { if (!controller.signal.aborted && at === epoch.current) setError(error.message); });
    return () => { controller.abort(); epoch.current++; };
  }, [goal.project, goal.id, goal.revision]);
  const open = async (item: GoalRecord["artifacts"][number]) => {
    const at = epoch.current;
    if (busy) return;
    setBusy(true); setError(""); setOpened(null); setVisual(null);
    try {
      const proof = goal.visualEvidence?.find(value => value.artifactId === item.id);
      const response = await fetch(item.kind === "unity_capture" ? url : `${url}&artifact=${encodeURIComponent(item.id)}`, item.kind === "unity_capture" ? {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "read-visual", id: goal.id, visualEvidenceId: proof?.id }),
      } : undefined);
      const data = await response.json();
      if (response.status === 409 && data.integrity === "mismatch") {
        throw new Error([item.relativePath, data.error, "저장 당시 SHA-256 · " + data.recordedSha256,
          "현재 파일 SHA-256 · " + data.currentSha256].join("\n"));
      }
      if (!response.ok || !data.ok) throw new Error(data.error || "산출물 조회 실패");
      if (at !== epoch.current) return;
      if (data.visual) setVisual(data.visual);
      else setOpened({ kind: item.kind, title: label(item.kind), content: data.content, filename: `${item.id}.json`, verified: data.integrity === "verified", currentSha256: data.currentSha256 });
    } catch (error) { if (at === epoch.current) setError(error instanceof Error ? error.message : "산출물을 열지 못했습니다."); }
    finally { if (at === epoch.current) setBusy(false); }
  };
  const openLatestNote = async () => {
    const at = epoch.current;
    setBusy(true); setError(""); setDownloadableNote(null); setNote(null); setNoteMessage(""); setNotePath("");
    try {
      const response = await fetch(url + "&supervisorNote=latest");
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "감독 노트 조회 실패");
      if (at !== epoch.current) return;
      if (data.note) { setNote(data.note); setNotePath(data.note.notePath); }
      else setNoteMessage("이 목표에서 볼트에 저장한 감독 노트가 없습니다.");
    } catch (failure) {
      if (at === epoch.current) setError(failure instanceof Error ? failure.message : "감독 노트를 열지 못했습니다.");
    } finally { if (at === epoch.current) setBusy(false); }
  };
  const compareCurrent = async (saveToVault = false) => {
    const at = epoch.current;
    setOpened(null); setVisual(null);
    setBusy(true); setDownloadableNote(null); setNote(null); setNoteMessage(""); setNotePath(""); setRecheck(undefined); setError("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "recheck-supervisor", saveToVault, id: goal.id, expectedRevision: goal.revision }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "현재 파일을 대조하지 못했습니다.");
      if (at === epoch.current) {
        setRecheck(data.audit);
        setNotePath(data.notePath || "");
        if (data.noteError) {
          setError("옵시디안 저장 실패 · " + data.noteError);
          setDownloadableNote(data.downloadableNote ?? null);
        }
      }
    } catch (failure) {
      if (at === epoch.current) setError(failure instanceof Error ? failure.message : "감독 재확인 실패");
    } finally { if (at === epoch.current) setBusy(false); }
  };
  const label = (kind: string) => ({ change_journal: "변경·백업 기록", unity_test_log: "Unity 테스트 원본", unity_capture: "실행 화면 증거" }[kind] || "산출물 원본");
  return <section className="knowledge-form" aria-label="목표 결과와 보고서">
    <h3>결과 · 보고서 · 산출물</h3>
    <p>저장된 기록을 기준으로 보여 줍니다. 보고서 조회·다운로드는 AI 호출이나 테스트 재실행을 하지 않습니다.</p>
    {error && <p role="alert" className="ds-err whitespace-pre-line break-words">{error}</p>}
    {!report && !error && <p role="status">저장된 감독 기록과 보고서를 읽고 있습니다…</p>}
    {report && <>
      {report.supervisor && goal.approval && <button className="btn small" disabled={busy} onClick={() => void compareCurrent()}>현재 파일과 테스트 근거 다시 대조</button>}
      {recheck && <button className="btn small" disabled={busy} onClick={() => void compareCurrent(true)}>다시 대조해 옵시디안에 저장</button>}
      {report.supervisor && <button className="btn small" disabled={busy} onClick={() => void openLatestNote()}>최근 저장한 감독 노트 열기</button>}
      {downloadableNote && <button className="btn small" onClick={() => download(downloadableNote.content, downloadableNote.filename, "text/markdown;charset=utf-8")}>이번 감독 재대조 노트 내려받기 (.md)</button>}
      {noteMessage && <p role="status">{noteMessage}</p>}
      {note && <section aria-label="최근 저장한 감독 노트"><h4>최근 저장한 감독 노트</h4><p>{note.unchanged ? "저장 당시 내용과 일치합니다." : "저장 후 편집된 내용입니다."}</p><pre className="ds-result">{note.content}</pre></section>}
      {notePath && <p role="status">감독 재대조 노트 · <code>{notePath}</code></p>}
      {recheck && <p role="status">현재 파일 대조 결과입니다. 아래 다운로드 보고서는 실행 당시 기록입니다.</p>}
      <GoalSupervisorEvidence goal={goal} audit={recheck ?? report.supervisor} onOpenArtifact={open} busy={busy} />
      <p>완료 작업 {report.summary.completedTasks}/{report.summary.tasks}개 · 변경 파일 {report.summary.changedFiles}개 · 검증 증거 {report.summary.evidence}건 · 산출물 {report.summary.artifacts}개</p>
      <button className="btn" onClick={() => download(report.markdown, report.filename, "text/markdown;charset=utf-8")}>결과 보고서 내려받기 (.md)</button>
      <details><summary>읽기 쉬운 결과 보고서 보기 · 기록 버전 {report.summary.revision}</summary>
        <Markdown text={report.markdown} />
        {goal.evidence.map(proof => {
          const log = goal.artifacts.find(item => item.kind === "unity_test_log" && item.taskId === proof.taskId &&
            item.attemptId === proof.attemptId && item.relativePath === `${goal.id}/${proof.attemptId}/unity-${proof.runId}.json`);
          return log ? <button type="button" className="btn small" key={proof.id} disabled={busy}
            onClick={() => void open(log)}>Unity 원본 로그 열기 · {proof.runId}</button>
            : proof.adapter === "unity-coplay" && <p key={proof.id}>실행 {proof.runId} · 연결된 Unity 원본 로그 없음</p>;
        })}
      </details>
    </>}
    {!goal.artifacts.length && <p className="dim">아직 등록된 산출물이 없습니다. AI의 설명만으로 파일이 생성됐다고 표시하지 않습니다.</p>}
    {goal.artifacts.map(item => <div key={item.id} className="mcp-tool">
      <p><b>{label(item.kind)}</b> · {new Date(item.createdAt).toLocaleString("ko-KR")}</p>
      <p className="dim">시도 {item.attemptId} · {item.relativePath}</p>
      <button className="btn small" disabled={busy} onClick={() => void open(item)}>{label(item.kind)} 열기</button>
    </div>)}
    {opened && <details open ref={openedRef} tabIndex={-1}><summary>{opened.title}</summary>
      <p>{opened.verified ? "저장 당시 SHA-256과 일치합니다." : "이전 기록에 SHA-256이 없어 원본 일치를 확인할 수 없습니다."}</p>
      {opened.currentSha256 && <p>현재 파일 SHA-256 · <code className="break-all">{opened.currentSha256}</code></p>}
      {opened.kind === "change_journal" && <GoalChangeJournal content={opened.content} />}
      <button className="btn small" onClick={() => download(opened.content, opened.filename, "application/json;charset=utf-8")}>선택한 파일 내려받기</button>
      {opened.kind === "change_journal" ? <details><summary>JSON 원본 보기</summary><pre className="ds-result">{opened.content}</pre></details>
        : <pre className="ds-result">{opened.content}</pre>}</details>}
    {visual && <><p>실행 화면 · {new Date(visual.capturedAt).toLocaleString("ko-KR")} · 자동 품질 판정 아님</p><img width="100%" src={`data:image/png;base64,${visual.base64}`} alt="선택한 목표의 Unity 실행 화면 증거" /></>}
  </section>;
}
