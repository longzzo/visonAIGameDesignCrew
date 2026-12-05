import { useEffect, useRef, useState } from "react";
import type { AssetRecord } from "../../server/asset-store.mjs";

type Folder = { folder: string; folders: string[]; prefabs: string[] };

export function AssetPrefabPicker({ project, record, workdir, onSaved, restoreOnly = false }: {
  project: string; record: AssetRecord; workdir: string; restoreOnly?: boolean; onSaved: (record: AssetRecord) => void;
}) {
  const [folder, setFolder] = useState<Folder | null>(null);
  const [chosen, setChosen] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function request(action: string, location: { folder: string } | { prefabPath: string } | { confirmed: true }) {
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/asset-pipeline?project=" + encodeURIComponent(project), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: record.id, revision: record.revision, workdir, ...location })
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "프리팹 조회에 실패했습니다.");
      if (!mounted.current) return;
      if (result.record) { onSaved(result.record); setFolder(null); }
      else { setFolder(result); setChosen(""); }
    } catch (error) {
      if (mounted.current && (action === "unity-prefab-apply" || action === "unity-prefab-restore")) setReload(true);
      if (mounted.current) setMessage(error instanceof Error ? error.message : "프리팹 요청에 실패했습니다.");
    } finally { if (mounted.current) setBusy(false); }
  }
  async function refresh() {
    setBusy(true);
    try {
      const params = new URLSearchParams({ project, id: record.id });
      const response = await fetch("/api/asset-pipeline?" + params);
      const result = await response.json();
      if (!response.ok || !result.record) throw new Error();
      if (mounted.current) { onSaved(result.record); setReload(false); setMessage(""); }
    } catch {
      if (mounted.current) setMessage("대장 상태를 읽지 못했습니다. 다시 시도하세요.");
    } finally { if (mounted.current) setBusy(false); }
  }
  const browse = (path: string) => void request("unity-prefab-browse", { folder: path });
  const saved = record.prefabTarget;
  const targetMatches = saved && (restoreOnly || saved.candidateId === record.approval?.candidateId) &&
    workdir.trim().replace(/\\/g, "/").replace(/\/$/, "").toLowerCase() === saved.workdir.replace(/\\/g, "/").toLowerCase();
  return <fieldset disabled={busy}>
    <legend>{restoreOnly ? "이전 시안의 프리팹 원복" : "OBJ 적용 대상"}</legend>
    {saved && (restoreOnly || saved.candidateId === record.approval?.candidateId) && <p>최근 선택한 프리팹 · {saved.workdir} / {saved.prefabPath}</p>}
    {targetMatches && <div>
      <p>{saved.stage && !saved.exactRestore
        ? "이전 버전 기록입니다. 원복은 메시 참조만 확인합니다."
        : "Unity 프로젝트의 VisionEnginePrefabBackups 폴더에 적용 전 파일과 원복 직전 파일을 보관합니다. 원복할 때는 프리팹 파일 전체를 대조합니다. 이 폴더는 프로젝트 대장 백업과 별도로 보관하세요."}</p>
      {saved.exactRestore && <p className="break-all">프리팹 원본 · {saved.prefabHash}.bytes</p>}
      <p>{saved.stage === "applied" ? "승인 OBJ 적용됨" : saved.stage === "restored" ? "이전 메시로 원복됨" : saved.stage === "prepared" ? "변경 준비 기록 있음 · 적용 상태 재확인 가능" : "적용 대기"} · 연결한 Unity Editor의 프리팹을 변경합니다.</p>
      {!restoreOnly && saved.stage !== "applied" && <button className="btn" onClick={() => void request("unity-prefab-apply", { confirmed: true })}>선택한 프리팹에 승인 OBJ 적용</button>}
      {(saved.stage === "applied" || saved.stage === "prepared") && <button className="btn" onClick={() => void request("unity-prefab-restore", { confirmed: true })}>이전 메시로 원복</button>}
    </div>}
    {!restoreOnly && <button className="btn" onClick={() => browse("Assets")}>대상 프리팹 찾기</button>}
    {folder && <>
      <p>{folder.folder}</p>
      {folder.folder !== "Assets" && <button className="btn" onClick={() => browse(folder.folder.slice(0, folder.folder.lastIndexOf("/")))}>상위 폴더</button>}
      {folder.folders.map(name => <button className="btn" key={name} onClick={() => browse(folder.folder + "/" + name)}>📁 {name}</button>)}
      {folder.prefabs.length ? <label>프리팹 선택<select value={chosen} onChange={event => setChosen(event.target.value)}>
        <option value="">파일을 선택하세요</option>
        {folder.prefabs.map(name => <option key={name}>{name}</option>)}
      </select></label> : <p>이 폴더에 프리팹이 없습니다.</p>}
      <button className="btn" disabled={!chosen} onClick={() => void request("unity-prefab-select", { prefabPath: folder.folder + "/" + chosen })}>대장에 적용 대상 저장</button>
    </>}
    {message && <p role="status">{message}</p>}
    {reload && <button className="btn" onClick={() => void refresh()}>대장 상태 다시 읽기</button>}
  </fieldset>;
}
