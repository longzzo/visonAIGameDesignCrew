// 설치 파일과 Windows 실행 보고서가 같은 빌드를 가리키는지 생성기와 뷰어에서 함께 검사한다.
export function removalProjectEvidence(report) {
  const state = report?.removalState;
  const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null;
  const before = digest(state?.projectSha256Before);
  const after = digest(state?.projectSha256After);
  return { before, after, status: !before || !after ? "incomplete" : before === after ? "match" : "mismatch" };
}

export function windowsEvidenceFailures(report, installerSha256, appSha256) {
  if (!report || report.missing === true) return ["Windows 설치·제거 시험 기록 없음"];
  const failures = [];
  if (report.ok !== true) failures.push("시험 성공 기록");
  if (report.scope !== "full") failures.push("전체 Windows 시험 범위");
  if (typeof appSha256 !== "string" || !/^[a-f0-9]{64}$/.test(appSha256) ||
      report.runningAppSha256 !== appSha256) failures.push("실행한 앱과 배포 패키지의 SHA-256 일치");
  if (typeof installerSha256 !== "string" || !/^[a-f0-9]{64}$/.test(installerSha256) ||
      report.installerSha256 !== installerSha256) failures.push("설치 파일 SHA-256 일치");
  if (typeof report.desktopShortcut !== "string" || report.desktopShortcut.split(/[\\/]/).pop()?.toLowerCase() !== "vision engine.lnk")
    failures.push("설치된 바탕 화면 바로가기");
  if (typeof report.observedSplashTitle !== "string" || !report.observedSplashTitle.includes("준비 중")) failures.push("준비 창 표시");
  if (typeof report.observedWindowTitle !== "string" || !report.observedWindowTitle.includes("스튜디오")) failures.push("스튜디오 창 표시");
  for (const [key, label] of [
    ["desktop", "데스크톱 런타임 응답"], ["securityHeaders", "보안 헤더"], ["hostileHostBlocked", "호스트 검증"],
    ["hostileOriginBlocked", "요청 출처 검증"], ["singleInstance", "중복 실행 방지"],
    ["backupRoundTrip", "백업·복원"], ["runtimeAutoRecovery", "런타임 자동 복구"], ["uninstallVerified", "제거 확인"],
  ]) if (report[key] !== true) failures.push(label);
  const pids = ["app", "before", "after"].map(key => report.runtimeProcesses?.[key]);
  if (!pids.every(pid => Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff) || new Set(pids).size !== 3)
    failures.push("앱·복구 전후 Studio 프로세스 ID 대조");
  for (const [key, label] of [
    ["executableRemoved", "제거 후 실행 파일 정리"], ["shortcutRemoved", "제거 후 바로가기 정리"],
    ["uninstallRegistrationRemoved", "제거 후 설치된 앱 목록 정리"],
    ["projectFilePreserved", "제거 후 프로젝트 파일 해시 보존"],
  ]) if (report.removalState?.[key] !== true) failures.push(label);
  if (!Array.isArray(report.deckFormats) || !["html", "pdf", "pptx"].every(format => report.deckFormats.includes(format)))
    failures.push("HTML·PDF·PPTX 내보내기");
  if (report.steamReleaseAvailable !== true) failures.push("새 프로젝트 출시 보좌 열기");
  const worker = report.downloadedWindowsWorker;
  const validHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  if (removalProjectEvidence(report).status !== "match")
    failures.push("프로젝트 파일의 제거 전후 SHA-256 일치");
  const pdf = report.projectPdf;
  if (!validHash(pdf?.beforeBackup) || !["afterImport", "afterRecovery", "restoredAfterRecovery"].every(key => pdf[key] === pdf.beforeBackup))
    failures.push("프로젝트 PDF의 백업·복원 및 런타임 복구 전후 SHA-256 일치");
  if (!validHash(worker?.sha256) || worker.sha256 !== worker.shippedSha256) failures.push("내려받은 작업 PC 도구와 설치본 해시 일치");
  if (worker?.standalone !== true || worker.unity !== "6000.3.10f1" || !validHash(worker.sourceSha256))
    failures.push("작업 PC 도구 단독 실행·시험 프로젝트 검사");
  return failures;
}
