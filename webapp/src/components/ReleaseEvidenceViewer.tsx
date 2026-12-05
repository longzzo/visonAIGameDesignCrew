import { evaluateDistributionSettings } from "../../shared/distribution-settings.mjs";
import { removalProjectEvidence, windowsEvidenceFailures } from "../../shared/windows-evidence.mjs";
import { missingOfficeEvidence } from "../../shared/office-model-evidence.mjs";
import { useState, useRef } from "react";

const checks = {
  packageVerified: "설치 패키지 구성",
  windowsE2E: "Windows 설치·실행·복구·제거",
  signaturesValid: "앱·설치 파일 코드서명",
  updateChannelEnabled: "공개 업데이트 채널 설정",
  metadataComplete: "판매자·지원 정보",
} as const;

function signatureStatus(value: unknown) {
  switch (value) {
    case "Valid": return "유효";
    case "NotSigned": return "미서명";
    case "HashMismatch": return "파일 해시 불일치";
    case "NotTrusted": return "신뢰되지 않은 서명";
    case "UnknownError": return "서명 검사 오류";
    default: return "미확인";
  }
}

function readReport(text: string) {
  const doc = JSON.parse(text);
  if (doc?.schemaVersion !== 1 || doc.product !== "Vision Engine" || doc.edition !== "Desktop"
    || typeof doc.version !== "string" || !doc.version.trim()
    || Object.keys(checks).some(key => typeof doc.commercialGates?.[key] !== "boolean")) {
    throw new Error("Vision Engine 데스크톱 배포 검증 보고서를 선택하세요.");
  }
  const name = `VisionEngine-Setup-${doc.version}.exe`;
  const installers = Array.isArray(doc.artifacts) ? doc.artifacts.filter((item: { name?: string } | null) => item?.name === name) : [];
  const hash = installers.length === 1 ? installers[0].sha256 : undefined;
  const missingWindowsEvidence = windowsEvidenceFailures(doc.windowsE2E, hash, doc.packageVerification?.appSha256);
  const bytes = installers.length === 1 ? installers[0].bytes : undefined;
  const installer = typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash) && Number.isSafeInteger(bytes) && bytes > 0
    ? { name, hash, bytes: Number(bytes) } : null;
  const source = doc.packageVerification?.officeMemorial;
  const missing = missingOfficeEvidence(source);
  const memorial = {
    hash: typeof source?.sha256 === "string" && /^[a-f0-9]{64}$/.test(source.sha256) ? source.sha256 : "",
    provider: typeof source?.provider === "string" ? source.provider : "",
    taskId: typeof source?.taskId === "string" ? source.taskId : "",
    fileMatches: source?.fileMatches,
    rightsConfirmed: source?.commercialUseConfirmed,
    rightsEvidence: typeof source?.rightsEvidence === "string" ? source.rightsEvidence.trim() : "",
    supported: missing.length === 0, missing,
  };
  const verification = doc.packageVerification;
  const signatures = {
    installer: signatureStatus(verification?.installerSignature),
    app: signatureStatus(verification?.appSignature),
  };
  const settings = evaluateDistributionSettings(doc.distributionSettings);
  const supported = {
    updateChannelEnabled: settings.updateChannelEnabled,
    metadataComplete: settings.metadataComplete,
    packageVerified: verification?.ok === true && !!installer && verification.installerSha256 === installer.hash &&
      verification.installerBytes === installer.bytes,
    windowsE2E: missingWindowsEvidence.length === 0,
    signaturesValid: verification?.installerSignature === "Valid" && verification?.appSignature === "Valid",
  };
  const removal = removalProjectEvidence(doc.windowsE2E);
  const buildId = verification?.buildIdentity?.id;
  return { buildId, installer, removal, missingWindowsEvidence, signatures, supported, memorial, officeArt: doc.commercialGates.officeArtVerified, version: doc.version as string, gates: doc.commercialGates as Record<keyof typeof checks, boolean> };
}

function OfficeArtEvidence({ report }: { report: ReturnType<typeof readReport> }) {
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const art = report.memorial;
  async function compare() {
    setBusy(true);
    try {
      const response = await fetch(import.meta.env.BASE_URL + "office-village/memorial.glb", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const digest = await crypto.subtle.digest("SHA-256", await response.arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      setResult(hash === art.hash ? "실행 중인 앱의 기념비 파일이 보고서와 일치합니다." : "실행 중인 앱의 기념비 파일과 보고서의 SHA-256이 다릅니다.");
    } catch { setResult("실행 중인 앱에서 기념비 파일을 읽어 대조할 수 없습니다."); }
    finally { setBusy(false); }
  }
  return <details><summary>기념비 출처와 사용권 확인</summary>
    <p>대상 파일 · office-village/memorial.glb</p>
    <p>제작 서비스 · {art.provider || "미기록"} · 생성 작업 ID · {art.taskId || "미기록"}</p>
    <p>빌드 당시 파일 대조 · {art.fileMatches === true ? "일치" : art.fileMatches === false ? "일치 미확인" : "미기록"}</p>
    <p>상업 배포 권리 · {art.rightsConfirmed === true ? "빌드 보고서에 확인 기록 있음" : "증빙 확인 필요"}</p>
    {art.rightsEvidence && <p>보고서에 기록된 사용권 근거 · {art.rightsEvidence}</p>}
    {!art.supported && <><p>다음 확인 항목 · {art.missing.join(", ")}</p>
      <p>출처 기록 파일 · webapp/public/office-village/memorial-source.json</p></>}
    {art.hash && <><p className="break-all">보고서 SHA-256 · {art.hash}</p>
      <button type="button" className="btn small" disabled={busy} onClick={() => void compare()}>현재 앱의 기념비 파일 대조</button>
      {result && <p role="status">{result}</p>}</>}
  </details>;
}

type InstallerDigest = { bytes: number; sha256: string };
type HashInstaller = (file: File) => Promise<InstallerDigest>;

function InstallerComparison({ installer, hashFile }: {
  installer: { name: string; hash: string; bytes: number }; hashFile: HashInstaller;
}) {
  const [message, setMessage] = useState("");
  const request = useRef(0);
  async function compare(file?: File) {
    const ticket = ++request.current;
    if (!file) { setMessage(""); return; }
    if (file.size !== installer.bytes) { setMessage("파일 크기가 보고서와 다릅니다."); return; }
    setMessage("설치 파일의 SHA-256을 계산하고 있습니다…");
    try {
      const result = await hashFile(file);
      if (ticket === request.current) setMessage(result.bytes === installer.bytes && result.sha256 === installer.hash
        ? "설치 파일의 크기와 SHA-256이 보고서와 일치합니다." : "설치 파일의 SHA-256이 보고서와 다릅니다.");
    } catch {
      if (ticket === request.current) setMessage("파일을 읽지 못했거나 검사 중 변경됐습니다. 다시 선택하세요.");
    }
  }
  return <fieldset>
    <legend>받은 설치 파일 대조</legend>
    <label>{installer.name}<input type="file" accept=".exe" onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ""; void compare(file);
    }} /></label>
    {message && <p role="status">{message}</p>}
  </fieldset>;
}

export function ReleaseEvidenceViewer({ currentVersion, buildId }: { currentVersion?: string; buildId?: string }) {
  const hashFile = (window as Window & { veDesktop?: { hashSelectedInstaller?: HashInstaller } }).veDesktop?.hashSelectedInstaller;
  const [report, setReport] = useState<ReturnType<typeof readReport> | null>(null);
  const [error, setError] = useState("");
  const request = useRef(0);
  async function open(file?: File) {
    const ticket = ++request.current;
    setReport(null);
    setError("");
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error("1 MiB 이하의 배포 검증 보고서를 선택하세요.");
      const result = readReport(await file.text());
      if (ticket === request.current) setReport(result);
    } catch (cause) {
      if (ticket === request.current) setError(cause instanceof SyntaxError ? "JSON 파일을 읽을 수 없습니다." : String((cause as Error).message));
    }
  }
  return <details className="onb-ready">
    <summary>데스크톱 배포 검증 보고서 보기</summary>
    <label>빌드 폴더의 release-evidence JSON 파일
      <input type="file" accept=".json,application/json" onChange={event => void open(event.target.files?.[0])} />
    </label>
    {error && <p role="alert">{error}</p>}
    {report && <section aria-live="polite">
      <p>보고서 버전 {report.version}{currentVersion && " · 실행 중인 앱 " + currentVersion}</p>
      {currentVersion && report.version !== currentVersion && <p>다른 버전의 보고서입니다.</p>}
      <p role="status">{!buildId || typeof report.buildId !== "string" || !/^[a-f0-9]{64}$/.test(report.buildId)
        ? "빌드 ID 대조 불가 · 이 설치본의 검증 기록인지 확인하세요."
        : buildId === report.buildId && report.version === currentVersion ? "보고서에 기록된 빌드 ID가 같습니다."
        : "다른 설치본의 보고서입니다. 아래 결과를 현재 앱에 적용하지 마세요."}</p>
      {hashFile && report.installer && <InstallerComparison key={report.installer.hash} installer={report.installer} hashFile={hashFile} />}
      <p>선택한 파일에 기록된 검사 결과입니다.</p>
      <ul>{(Object.keys(checks) as Array<keyof typeof checks>).map(key =>
        <li key={key}>{checks[key]} · {!report.gates[key] ? "미충족"
          : !report.supported[key] ? "통과 근거 부족" : "통과"}</li>)}
        <li>사무실 기념비 파일·배포 권리 · {report.officeArt === true ? (report.memorial.supported ? "통과" : "통과 근거 부족") : report.officeArt === false ? "미충족" : "이 보고서에 기록 없음"}</li></ul>
      <OfficeArtEvidence key={report.version + report.memorial.hash} report={report} />
      {report.gates.packageVerified && !report.supported.packageVerified && <p>패키지 검사 결과와 산출물 목록에서 같은 설치 파일의 SHA-256과 크기를 확인해야 합니다. 이전 형식은 검사 당시 지문이 생략될 수 있습니다.</p>}
      <details><summary>코드서명 검사 기록</summary>
        <p>설치 파일 · {report.signatures.installer}</p>
        <p>앱 실행 파일 · {report.signatures.app}</p>
      </details>
      <details><summary>제거 전후 프로젝트 파일 대조</summary>
        <p>시험 프로젝트의 project.json · {{ match: "두 파일의 SHA-256 일치", mismatch: "두 파일의 SHA-256 불일치", incomplete: "대조에 필요한 지문 부족" }[report.removal.status]}</p>
        <p className="break-all">제거 전 SHA-256 · {report.removal.before ?? "유효한 기록 없음"}</p>
        <p className="break-all">제거 후 SHA-256 · {report.removal.after ?? "유효한 기록 없음"}</p>
      </details>
      {!!report.missingWindowsEvidence.length && <details>
        <summary>Windows 시험 확인이 필요한 항목</summary>
        <ul>{report.missingWindowsEvidence.map(label => <li key={label}>{label}</li>)}</ul>
      </details>}
    </section>}
  </details>;
}
