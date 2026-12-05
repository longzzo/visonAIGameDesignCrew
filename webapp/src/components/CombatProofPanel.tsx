import { useRef, useState } from "react";
import type { SteamCandidateView } from "../../shared/steam-release";
import { compareCombat, type CombatTest } from "../../shared/combat-proof";
import { restoreCombat } from "../../shared/combat-archive";

const labels = { boss: "보스 압력파", vent: "수문 증기" };
const modes = ["boss", "vent"] as const;
const hint = "선택한 파일은 이 창에서만 대조합니다. JSON만으로 실제 실행·화면 표시를 증명할 수 없고, 감독의 목표 판정이나 출시 승인에는 반영되지 않습니다.";
type Entry = { text?: string; sha?: string; error?: string };
const commands = String.raw`$folder = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $folder -ErrorAction Stop
foreach ($mode in 'Boss','Vent') {
  $flags = '-batchmode -force-d3d11 -emberProfile "{0}\profile" -logFile "{0}\{1}.log" -ember{1}Proof "{0}\{1}"' -f $folder,$mode
  $run = Start-Process .\Emberkeeper.exe -ArgumentList $flags -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop
  if ($run.ExitCode -ne 0) { throw "$mode 시험 실패. $folder 에서 로그를 확인하세요." }
}
Invoke-Item -LiteralPath $folder`;

export function CombatProofPanel({ candidate }: { candidate: SteamCandidateView }) {
  const [files, setFiles] = useState<Partial<Record<CombatTest, Entry>>>({});
  const pending = useRef({ boss: 0, vent: 0 });
  const [message, setMessage] = useState("");
  const [sequence, setSequence] = useState(0);
  async function reopen(file?: File) {
    if (!file) return;
    const boss = ++pending.current.boss, vent = ++pending.current.vent;
    const current = () => boss === pending.current.boss && vent === pending.current.vent;
    setSequence(n => n + 1);
    setFiles({});
    setMessage("원본 기록 대조 중…");
    try {
      if (file.size > 1048576) throw new Error("1MB 이하의 대조 파일을 선택하세요.");
      const restored = await restoreCombat(await file.text(), candidate.build.buildGuid, candidate.build.bundle.sha256);
      if (!current()) return;
      setFiles(restored);
      setMessage("원본 2개를 현재 후보의 대장과 밸런스에 다시 대조했습니다.");
    } catch (error) {
      if (current()) setMessage(error instanceof SyntaxError ? "대조 파일의 JSON 형식 오류" : String(error));
    }
  }
  async function read(mode: CombatTest, file?: File) {
    setMessage("");
    const token = ++pending.current[mode];
    function put(value?: Entry) {
      if (pending.current[mode] === token) setFiles(old => ({ ...old, [mode]: value }));
    }
    put();
    if (!file) return;
    if (file.size > 65536) return put({ error: "64KB 이하의 실행 기록을 선택하세요." });
    try {
      const bytes = await file.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      put({ text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
        sha: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("") });
    } catch { put({ error: "파일 읽기 또는 해시 계산 실패" }); }
  }
  const results = modes.map(mode => {
    const file = files[mode];
    return { mode, label: labels[mode], sha: file?.sha,
      lines: file?.error ? [file.error] : compareCombat(candidate, mode, file?.text) };
  });
  const report = JSON.stringify({ hint, buildGuid: candidate.build.buildGuid, zip: candidate.build.bundle.sha256,
    balance: candidate.design.packedSha256, results }, null, 2);
  const complete = modes.every(mode => {
    try { return JSON.parse(files[mode]?.text?.replace(/^\uFEFF/, "") ?? "")?.buildGuid === candidate.build.buildGuid; }
    catch { return false; }
  });
  const archive = complete ? JSON.stringify({ format: "ve-combat-1", ...JSON.parse(report), files }) : "";
  return <details className="orch-card card-output">
    <summary>Windows 전투 실행 기록 대조</summary>
    <p>{hint}</p>
    <p>잔불지기 테스트 빌드에서 만든 결과를 선택하세요. 보스 이미지가 없다면 Unity에서 단일 스프라이트를 선택해 Assets → Vision Engine → 보스 예고 이미지 지정 후 다시 빌드하세요.</p>
    <details><summary>실행 기록 만드는 방법</summary>
      <p>팀에서 검토한 빌드 ZIP을 풀고 Emberkeeper.exe가 있는 폴더에서 PowerShell을 여세요. 아래 명령을 복사해 실행하면 별도 임시 저장 공간에서 시험합니다. 열린 폴더 안의 Boss와 Vent에서 결과와 화면을 확인하고 보관하세요.</p>
      <textarea readOnly aria-label="Windows 전투 시험 명령" rows={8} value={commands} onFocus={event => event.target.select()} />
    </details>
    <p><label>원본 포함 대조 파일 다시 열기 <input type="file" accept=".json" aria-label="전투 기록 다시 열기"
      onChange={event => { void reopen(event.target.files?.[0]); event.target.value = ""; }} /></label></p>
    {message && <p role="status">{message}</p>}
    {results.map(({mode, label, lines, sha}) => <fieldset key={sequence + mode}>
      <legend>{label}</legend>
      <label>{mode}-result.json <input type="file" accept=".json" aria-label={label + " 실행 기록"}
        onChange={event => void read(mode, event.target.files?.[0])}/></label>
      <div role="status">{lines.map((line,i) => <p key={i} className="deliver-path">{line}</p>)}</div>
      {sha && <small>읽은 기록 SHA-256 · <code title={sha}>{sha.slice(0, 16)}</code></small>}
    </fieldset>)}
    <a className="btn small" download={"combat-" + candidate.build.buildGuid + ".json"}
      href={"data:application/json;charset=utf-8," + encodeURIComponent(report)}>대조 결과 저장 · 요약만</a>
    {complete && <a className="btn small" download={"recheck-" + candidate.build.buildGuid + ".json"}
      href={"data:application/json;charset=utf-8," + encodeURIComponent(archive)}>원본 포함 저장 · 재검사용</a>}
    <p>재검사용 저장에는 이번 빌드의 기록 두 개가 필요합니다. 원본 전체가 포함되므로 공유 전에 내용을 확인하세요. 저장된 해시도 편집할 수 있어 작성자나 실행 여부를 보증하지 않습니다.</p>
  </details>;
}
