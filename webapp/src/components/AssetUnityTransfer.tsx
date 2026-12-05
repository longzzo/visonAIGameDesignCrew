import { candidateLabel, transferLoadingSummary } from "../lib/asset-review-report";
import { useRef, useEffect, useState } from "react";
import type { AssetTransferPreview } from "../../server/asset-unity.mjs";
import type { AssetRecord } from "../../server/asset-store.mjs";
import { AssetPrefabPicker } from './AssetPrefabPicker';
import { AssetUnitySettings } from "./AssetUnitySettings";

export function AssetUnityTransfer({ project, record, onSaved }: { project: string; record: AssetRecord; onSaved: (record: AssetRecord) => void }) {
  const [workdir, setWorkdir] = useState(() => record.prefabTarget?.workdir ?? record.transfers?.at(-1)?.workdir ?? "");
  const [preview, setPreview] = useState<AssetTransferPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [includeMesh, setIncludeMesh] = useState(false);
  const mesh = record.editableSources?.find(source => source.candidateId === record.approval?.candidateId && /\.obj$/i.test(source.name));
  const [busy, setBusy] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [message, setMessage] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = async (action: string) => {
    if (busy || settingsBusy) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/asset-pipeline?project=${encodeURIComponent(project)}`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: record.id, revision: record.revision, workdir, confirmed, includeMesh, previewHash: preview?.previewHash }) });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "Unity 가져오기 요청 실패");
      if (!alive.current) return;
      if (action === "unity-preview") { setPreview(result.preview); setConfirmed(false); }
      else { onSaved(result.record); setPreview(null); setConfirmed(false); setMessage("승인 원본과 출처 파일을 보존했습니다. Unity 로딩·장면 적용은 아직 검증하지 않았습니다."); }
    } catch (error) { if (alive.current) { setMessage(error instanceof Error ? error.message : "가져오기 실패"); setPreview(null); setConfirmed(false); } }
    finally { if (alive.current) setBusy(false); }
  };
  return <fieldset className="knowledge-form" disabled={busy || settingsBusy}>
    <legend>승인 시안 → Unity 가져오기</legend>
    <p>선택한 Unity 프로젝트의 Assets/VisionEngineGenerated 아래 새 폴더에 원본·출처 파일을 보존합니다. 기존 파일을 덮어쓰거나 Editor·장면을 자동 실행하지 않습니다.</p>
    <label>Unity 프로젝트 폴더<input className="onb-key" value={workdir} onChange={event => { setWorkdir(event.target.value); setPreview(null); setConfirmed(false); }} /></label>
    {mesh && <label><input type="checkbox" checked={includeMesh} onChange={event => {
      setIncludeMesh(event.target.checked); setConfirmed(false); setPreview(null);
    }} />메시 승인 확인 후 OBJ도 가져오기 · {mesh.name}</label>}
    <button className="btn" disabled={!workdir.trim()} onClick={() => void run("unity-preview")}>가져올 경로·원본 확인</button>
    {preview && preview.revision !== record.revision && <p role="status">대장이 변경됐습니다. 현재 승인본의 경로와 파일을 다시 확인하세요.</p>}
    {preview && preview.revision === record.revision && <><p role="status">{record.approval && candidateLabel(record, record.approval.candidateId)} · {preview.existing ? "확인 시점에 Unity 대상 파일과 승인본의 SHA-256 일치" : "Unity 대상 폴더에 아직 복사되지 않음"}</p>
      <p>대상 프로젝트 · {preview.workdir}</p><p>대상 폴더 · {preview.destination}</p><pre className="ds-result">{preview.unityVersion}</pre>
      <p>{preview.coplayDeclaration === "declared"
        ? "프로젝트의 패키지 목록에 Coplay가 있습니다. 에디터를 열고 MCP 도구 서버에서 같은 프로젝트의 연결을 확인하세요."
        : preview.coplayDeclaration === "unlisted"
          ? "프로젝트의 패키지 목록에 Coplay가 없습니다. 파일을 가져온 뒤 Unity의 Project 창에서 아래 경로를 열어 확인할 수 있습니다."
          : "Coplay 패키지 목록을 확인할 수 없습니다. 파일을 가져온 뒤 Unity의 Project 창에서 아래 경로를 열어 확인할 수 있습니다."}</p>
      <p>Unity에서 확인할 이미지 · <code>{preview.imagePath}</code></p>
      {preview.files.map(file => <p key={file.name}>{file.name} · {file.bytes.toLocaleString()}바이트 · SHA-256 {file.sha256}</p>)}
      {!!preview.materialLibraries?.length && <div>
        <p>OBJ가 참조하는 별도 재질 파일입니다. Unity에서 원본 재질을 사용하려면 아래 파일을 별도로 준비하세요.</p>
        <ul>{preview.materialLibraries.map(name => <li key={name}><code>{name}</code></li>)}</ul>
      </div>}
      <p>{preview.existing ? "가져오면 확인한 파일을 재사용합니다." : "가져오면 새 폴더를 만듭니다."} 사용권 · {preview.licenseStatus === "user_confirmed" ? "사용자 확인" : preview.licenseStatus === "restricted" ? "사용 제한" : "확인 필요"}</p>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />대상 프로젝트·파일·라이선스 상태를 확인했으며 이 경로에 가져옵니다.</label>
      <button className="btn primary" disabled={!confirmed} onClick={() => void run("unity-transfer")}>확인한 Unity 폴더로 가져오기</button>
    </>}
    {message && <p role="status">{message}</p>}
    {workdir.trim() && mesh && record.transfers?.some(item => item.meshSha256 === mesh.sha256) &&
      <AssetPrefabPicker key={project + record.id + record.revision + workdir} project={project} record={record} workdir={workdir} onSaved={onSaved} />}
    <AssetUnitySettings project={project} record={record} workdir={workdir} onSaved={onSaved} onBusy={setSettingsBusy} />
    {record.transfers?.map((value, index) => <p key={index}>파일 복사 기록 · {value.candidateId ? candidateLabel(record, value.candidateId) : "전송 당시 시안 ID 미기록"} · {value.workdir} / {value.imagePath}{value.meshPath && <> · OBJ {value.meshPath} · SHA-256 {value.meshSha256}</>} · {new Date(value.at).toLocaleString("ko-KR")} · {transferLoadingSummary(record, value)}</p>)}
  </fieldset>;
}
