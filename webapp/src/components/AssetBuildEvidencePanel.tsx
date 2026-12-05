import { useRef, useState } from "react";
import { AssetFrameReview } from "./AssetFrameReview";
import { candidateLabel } from "../lib/asset-review-report";
import type { AssetRecord } from "../../server/asset-store.mjs";

const frameLabels = { A: "빌드 A 기준 화면 PNG", B: "빌드 B 리터치 화면 PNG", restored: "A 재실행 화면 PNG" };
const frameKeys = ["A", "B", "restored"] as const;
const runKeys = ["Run-A", "Run-B", "Run-Restore-A"] as const;
const metricLabels = [
  ["observedParticles", "파티클 수"], ["meshVertices", "메시 정점 수"],
  ["spriteWidth", "스프라이트 너비 (px)"], ["spriteHeight", "스프라이트 높이 (px)"],
  ["warningTick", "공격 예고 시작 틱"], ["burstTick", "공격 발동 틱"],
] as const;
type FrameKey = (typeof frameKeys)[number];

function readFrame(file: File) {
  if (file.size > 1024 * 1024) throw new Error("각 캡처 PNG는 1 MiB 이하여야 합니다.");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("캡처 파일을 열지 못했습니다."));
    reader.readAsDataURL(file);
  });
}

function PlayerDataCheck({variant,hash,guid}:{variant:string;hash:string;guid:string}) {
  const [status,setStatus]=useState("현재 파일 미확인");
  const ticket=useRef(0);
  async function check(file?:File) {
    const n=++ticket.current;
    if (!file) {setStatus("현재 파일 미확인");return;}
    if (file.size>64*1024*1024 || !file.size) {setStatus("비어 있지 않은 64 MiB 이하 파일을 선택하세요.");return;}
    setStatus("파일을 읽는 중…");
    try {
      const bytes=await file.arrayBuffer();
      const digest=await crypto.subtle.digest("SHA-256",bytes);
      const actual=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
      if(n===ticket.current) setStatus((actual===hash?"선택 파일 일치":"선택 파일 불일치")+" · "+file.name+
        " · "+actual.slice(0,12)+" · "+new Date().toLocaleTimeString("ko-KR"));
    } catch {if(n===ticket.current)setStatus("파일을 읽지 못했습니다. 다시 선택하세요.");}
  }
  return <fieldset className="knowledge-form">
    <legend>빌드 {variant} · {guid}</legend>
    <p>보고서 SHA-256 · <code>{hash.slice(0,32)}<wbr/>{hash.slice(32)}</code></p>
    <input type="file" aria-label={"빌드 "+variant+" 플레이어 데이터"} onChange={event=>{
      const file=event.target.files?.[0];event.target.value="";void check(file);
    }}/>
    <p role="status">{status}</p>
  </fieldset>;
}

export function AssetBuildEvidencePanel({ project, record, busy, run, mutate }: {
  project: string;
  record: AssetRecord;
  busy: boolean;
  run: (operation: () => Promise<void>) => Promise<void>;
  mutate: (action: string, fields: object) => Promise<void>;
}) {
  const retouches = record.candidates.filter(candidate => candidate.retouch);
  const [retouchId, setRetouchId] = useState(retouches.at(-1)?.id ?? "");
  const [baselineId, setBaselineId] = useState("");
  const [sceneLabel, setSceneLabel] = useState("");
  const [report, setReport] = useState<File | null>(null);
  const [frames, setFrames] = useState<Partial<Record<FrameKey, File>>>({});
  const [consent, setConsent] = useState(false);
  const [reset, setReset] = useState(0);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const comparisonNodes = useRef(new Map<string, HTMLDetailsElement>());
  const openComparison = (id: string) => {
    const target = comparisonNodes.current.get(id);
    if (!target) return;
    target.open = true;
    target.scrollIntoView({ block: "start" });
  };
  const comparisons = record.buildEvidence ?? [];
  const evidenceNames = Object.fromEntries(comparisons.map(item => [
    item.id, [item.sceneLabel, candidateLabel(record, item.candidateIds.A) + " → " + candidateLabel(record, item.candidateIds.B), new Date(item.at).toLocaleString("ko-KR")].filter(Boolean).join(" · "),
  ]));
  const selected = retouches.find(candidate => candidate.id === retouchId);
  const baselines = selected && record.candidates.filter((image, index) => image.id === selected.retouch?.parentId ||
    (index < record.candidates.indexOf(selected) && record.history.some(event => event.action === "approved" && event.candidateId === image.id)));
  const baseline = baselines?.find(image => image.id === baselineId)?.id ?? selected?.retouch?.parentId;
  async function selectBundle(files: File[]) {
    setConsent(false);
    setReport(null);
    setFrames({});
    setReset(value => value + 1);
    const json = files.filter(file => /\.json$/i.test(file.name));
    const png = files.filter(file => /\.png$/i.test(file.name));
    if (files.length !== 4 || json.length !== 1 || png.length !== 3)
      throw new Error("빌드 보고서 JSON 하나와 기준·리터치·복원 PNG 세 개를 함께 선택하세요.");
    if (json[0].size > 65536 || png.some(file => file.size > 1024 * 1024))
      throw new Error("보고서는 64 KiB, 캡처는 파일당 1 MiB 이하여야 합니다.");
    let runs;
    try { runs = JSON.parse((await json[0].text()).replace(/^\uFEFF/, "")).runs; }
    catch { throw new Error("빌드 보고서 JSON을 읽을 수 없습니다."); }
    const hashes = runKeys.map(key => runs?.[key]?.screenshotSha256);
    if (!hashes.every(hash => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash)) ||
      hashes[0] !== hashes[2] || hashes[0] === hashes[1]) throw new Error("보고서의 A·B·A 재실행 캡처 해시를 확인하세요.");
    const checked = await Promise.all(png.map(async file => {
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      return { file, hash: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("") };
    }));
    const originals = checked.filter(item => item.hash === hashes[0]);
    const revised = checked.find(item => item.hash === hashes[1]);
    if (originals.length !== 2 || !revised) throw new Error("선택한 PNG와 보고서의 캡처 해시가 일치하지 않습니다.");
    const restored = originals.filter(item => /(?:restor(?:e|ed)|복원|재실행)/i.test(item.file.name));
    if (restored.length !== 1) throw new Error("기준과 복원 이미지의 해시가 같습니다. 복원 파일명에 restored를 넣거나 파일을 개별 선택하세요.");
    setReport(json[0]);
    setFrames({ A: originals.find(item => item !== restored[0])!.file, B: revised.file, restored: restored[0].file });
  }
  const submit = async () => {
    if (!report || !selected?.retouch || !baseline || !frames.A || !frames.B || !frames.restored) return;
    if (report.size > 64 * 1024) throw new Error("빌드 보고서 JSON은 64 KiB 이하여야 합니다.");
    let reportData: unknown;
    try { reportData = JSON.parse((await report.text()).replace(/^\uFEFF/, "")); }
    catch { throw new Error("빌드 보고서 JSON을 읽을 수 없습니다."); }
    const [A, B, restored] = await Promise.all([readFrame(frames.A), readFrame(frames.B), readFrame(frames.restored)]);
    await mutate("add-build-evidence", { consent, sceneLabel, candidateIds: { A: baseline, B: selected.id }, report: reportData, frames: { A, B, restored } });
    setSceneLabel("");
    setFrames({});
    setReport(null);
    setConsent(false);
    setReset(value => value + 1);
  };
  return <section className="knowledge-form">
    <h3>Windows A/B 빌드 증거</h3>
    {[...comparisons].reverse().map(evidence => {
      const runs = evidence.report.runs;
      const labels = { A: candidateLabel(record, evidence.candidateIds.A), B: candidateLabel(record, evidence.candidateIds.B) };
      const parent = record.candidates.find(image => image.id === evidence.candidateIds.B)?.retouch?.parentId;
      const metrics = metricLabels.filter(([field]) => runKeys.some(key => runs[key][field] !== undefined));
      const base = "/api/asset-pipeline?" + new URLSearchParams({ project, id: record.id, build: evidence.id }).toString();
      return <details key={evidence.id} id={`asset-build-${record.id}-${evidence.id}`} ref={node => {
        if (node) comparisonNodes.current.set(evidence.id, node);
        else comparisonNodes.current.delete(evidence.id);
      }} onToggle={event => {
        const isOpen = event.currentTarget.open;
        setOpened(previous => previous[evidence.id] === isOpen ? previous : { ...previous, [evidence.id]: isOpen });
      }}>
        <summary>빌드 A/B 화면 보기 · {evidenceNames[evidence.id]}</summary>
        {opened[evidence.id] && <>
          <p>비교 기준 A · {labels.A}</p>
          {parent && parent !== evidence.candidateIds.A && <p>리터치 작업의 시작 버전 · {candidateLabel(record, parent)}</p>}
          <p>보고서와 PNG 파일 대조 완료 · A 재실행 프레임 일치 · Unity {evidence.report.builds.A.Unity}</p>
          <p>보관된 기록입니다. 현재 빌드에서 테스트를 새로 실행한 결과는 아닙니다.</p>
          <details>
            <summary>현재 PC의 플레이어 데이터 대조</summary>
            <p>보고서 작성 때 해시를 구한 파일을 고르세요. 단일 파일이면 예를 들어 게임의 _Data 폴더 안 globalgamemanagers입니다. 여러 파일을 합쳐 계산한 값은 이 방법으로 확인할 수 없습니다.</p>
            <p>파일은 업로드하지 않습니다. 선택 시점의 파일 하나만 비교하며 전체 빌드·화면·실행 여부는 별도 검증이 필요합니다.</p>
            {(["A","B"] as const).map(side=><PlayerDataCheck key={side} variant={side}
              hash={evidence.report.builds[side].PlayerDataSHA256} guid={evidence.report.builds[side].BuildGUID}/>)}
          </details>
          {metrics.length > 0 && <table>
            <caption>Windows 플레이어 실행 보고서의 측정값</caption>
            <thead><tr><th scope="col">측정 항목</th><th scope="col">기준 A</th><th scope="col">리터치 B</th><th scope="col">A 재실행</th></tr></thead>
            <tbody>{metrics.map(([field, label]) => <tr key={field}><th scope="row">{label}</th>
              {runKeys.map(key => <td key={key}>{runs[key][field]?.toLocaleString("ko-KR") ?? "미기록"}</td>)}
            </tr>)}</tbody>
          </table>}
          <AssetFrameReview endpoint={base} evidence={evidence} labels={labels} initial={record.frameReviews} revision={record.revision}
            related={comparisons.slice(comparisons.indexOf(evidence) + 1)}
            names={evidenceNames} openComparison={openComparison} busy={busy} run={run} mutate={mutate} />
        </>}
      </details>;
    })}
    <details>
      <summary>Windows 빌드 증거 가져오기</summary>
      <fieldset key={reset} className="knowledge-form" disabled={busy}>
        <legend>보고서와 캡처 파일</legend>
        <label>캡처 장면 이름 (선택)<input value={sceneLabel} maxLength={100} placeholder="예: 보스 압력파 예고 · 고대비" onChange={event => setSceneLabel(event.target.value)} /></label>
        <p>Unity 실행에서 확보한 빌드 보고서와 A·B·A 재실행의 화면을 보관합니다.</p>
        <label>보고서와 캡처 한 번에 선택<input type="file" multiple accept=".json,.png" onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          if (files.length) void run(() => selectBundle(files));
        }} /></label>
        <label>빌드에 사용한 리터치 버전<select className="knowledge-title" value={retouchId} onChange={event => { setRetouchId(event.target.value); setBaselineId(""); setConsent(false); }}>
          {retouches.map(candidate => <option key={candidate.id} value={candidate.id}>{candidateLabel(record, candidate.id)}</option>)}
        </select></label>
        {baselines && <label>비교 기준 A<select className="knowledge-title" value={baseline} onChange={event => { setBaselineId(event.target.value); setConsent(false); }}>
          {baselines.map(image => <option key={image.id} value={image.id}>{candidateLabel(record, image.id)} · {image.id === selected?.retouch?.parentId ? "직접 기준본" : "이전 승인본"}</option>)}
        </select></label>}
        <label>빌드 보고서 JSON<input className="onb-key" type="file" accept=".json" onChange={event => { setReport(event.target.files?.[0] ?? null); setConsent(false); }} /></label>
        {frameKeys.map(key => <label key={key}>{frameLabels[key]}
          <input className="onb-key" type="file" accept=".png" onChange={event => {
            const file = event.target.files?.[0];
            setFrames(previous => ({ ...previous, [key]: file }));
            setConsent(false);
          }} />
        </label>)}
        {report && frameKeys.every(key => frames[key]) && <p role="status">보고서 {report.name} · 기준 {frames.A?.name} · 리터치 {frames.B?.name} · 복원 {frames.restored?.name}</p>}
        <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />이 보고서와 캡처를 프로젝트 백업에 포함합니다.</label>
        <button className="btn" disabled={!consent || !report || !selected || !frameKeys.every(key => frames[key])}
          onClick={() => void run(submit)}>빌드 증거 저장</button>
      </fieldset>
    </details>
  </section>;
}
