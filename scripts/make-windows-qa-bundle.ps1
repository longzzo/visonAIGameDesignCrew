[CmdletBinding()]
param([Parameter(Mandatory)][string]$ReleaseEvidence, [string]$OutputDirectory)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$evidence = Get-Item -LiteralPath $ReleaseEvidence
$report = Get-Content -LiteralPath $evidence.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $report.version
if ($version -notmatch '^\d+\.\d+\.\d+$' -or $report.commercialGates.packageVerified -ne $true) {
  throw "패키지 검사를 통과한 팀 배포 보고서가 필요합니다."
}
$name = "VisionEngine-Setup-$version.exe"
$installer = Join-Path $evidence.DirectoryName $name
$hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
$entries = @($report.artifacts | Where-Object name -eq $name)
if ($entries.Count -ne 1 -or $entries[0].sha256 -ne $hash) { throw "설치 파일과 보고서의 SHA-256이 다릅니다." }
$launcher = @'
[CmdletBinding()]
param([switch]$InstallTest, [switch]$DesktopOnly)
$ErrorActionPreference = "Stop"
$options = @{
  InstallerPath = Join-Path $PSScriptRoot "__INSTALLER__"
  ExpectedInstallerSha256 = "__HASH__"
  ReportPath = Join-Path $PSScriptRoot "windows-e2e-report.json"
}
$check = Join-Path $PSScriptRoot "windows-release-e2e.ps1"
if ($DesktopOnly) {
  $options.DesktopOnly = $true
  $options.ReportPath = Join-Path $PSScriptRoot "windows-desktop-report.json"
}
$started = [DateTimeOffset]::UtcNow
try {
  if ($InstallTest) {
    $destination = $options.ReportPath
    $options.ReportPath = Join-Path $PSScriptRoot ("qa-pending-{0}.tmp" -f [guid]::NewGuid().ToString("N"))
    try {
      & $check @options
      if (Test-Path -LiteralPath $destination -PathType Leaf) {
        $archiveDirectory = Join-Path $PSScriptRoot "이전 시험 결과"
        [void][IO.Directory]::CreateDirectory($archiveDirectory)
        $stem = [IO.Path]::GetFileNameWithoutExtension($destination)
        $archiveName = "{0}-{1}-{2}.json" -f $stem, $started.ToString("yyyyMMdd-HHmmss"), [guid]::NewGuid().ToString("N")
        [IO.File]::Replace($options.ReportPath, $destination, (Join-Path $archiveDirectory $archiveName))
      } else {
        [IO.File]::Move($options.ReportPath, $destination)
      }
    } finally {
      if ([IO.File]::Exists($options.ReportPath)) { [IO.File]::Delete($options.ReportPath) }
    }
    return
  }
  $options.ReportPath = Join-Path $PSScriptRoot "windows-preflight.json"
  $json = & $check @options -PreflightOnly
  $result = $json | ConvertFrom-Json
} catch {
  $failure = $_
  $finished = [DateTimeOffset]::UtcNow
  $id = [guid]::NewGuid().ToString("N")
  $path = Join-Path $PSScriptRoot ("windows-qa-failure-{0}-{1}.json" -f $finished.ToString("yyyyMMdd-HHmmss"), $id)
  $record = [ordered]@{
    ok = $false
    mode = if (!$InstallTest) { "preflight" } elseif ($DesktopOnly) { "desktop" } else { "full" }
    startedAt = $started.ToString("o")
    finishedAt = $finished.ToString("o")
    installer = "__INSTALLER__"
    expectedInstallerSha256 = "__HASH__"
    message = $failure.Exception.Message
    script = Split-Path -Leaf $failure.InvocationInfo.ScriptName
    line = $failure.InvocationInfo.ScriptLineNumber
  }
  $record | ConvertTo-Json | Set-Content -LiteralPath $path -Encoding UTF8
  Write-Host "시험 실패 기록 · $path"
  throw
}
$json
Write-Host "사전 점검 기록 · $($options.ReportPath)"
if ($result.readyForInstallTest) { Write-Host "설치 시험을 시작할 준비가 됐습니다." }
elseif ($result.readyForDesktopTest) { Write-Host "데스크톱 단독 시험이 가능합니다. '데스크톱 설치 시험.cmd'를 실행하세요." }
else { foreach ($reason in $result.blockers) { Write-Host "· $reason" } }
'@
$batchTemplate = @'
@echo off
setlocal
set "PSModulePath="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0check.ps1"__OPTIONS__
set "qa_exit=%errorlevel%"
pause
exit /b %qa_exit%
'@
$guide = @"
# Vision Engine $version Windows 설치 시험

ZIP을 별도 Windows 시험 PC의 쓰기 가능한 폴더에 풉니다.

1. '설치 전 점검.cmd'를 두 번 클릭합니다. 기존 설치·실행 중인 앱·바로가기, 작업 PC 도구 시험용 Node.js, 설치 파일 지문을 확인합니다. 결과는 옆의 windows-preflight.json에 저장됩니다.
2. readyForInstallTest가 true이면 로그인된 시험용 데스크톱에서 '전체 설치 시험.cmd'를 두 번 클릭합니다. 실제 설치, 바로가기 실행, 복구와 제거를 시험합니다.

3. 성공하면 같은 폴더에 windows-e2e-report.json이 생성됩니다. 재시험이 성공하면 지난 결과를 '이전 시험 결과' 폴더에 보관하고 새 결과를 표시합니다. 실패하면 마지막 성공 보고서를 유지하고 windows-qa-failure-날짜-식별자.json에 실행 시각, 시험 종류, 오류 메시지와 스크립트 위치를 기록합니다. 해당 기록과 설치 파일을 함께 보관하세요.

Node.js가 없는 시험 PC에서 readyForDesktopTest가 true이면 '데스크톱 설치 시험.cmd'를 두 번 클릭합니다.

설치·실행·복구·제거 결과는 windows-desktop-report.json에 기록됩니다. 전체 출시 검증에는 작업 PC 도구의 단독 실행까지 확인한 windows-e2e-report.json이 필요합니다.
"@
$destination = if ($OutputDirectory) { (Get-Item -LiteralPath $OutputDirectory).FullName } else { $evidence.DirectoryName }
$zipPath = Join-Path $destination "Windows-QA-$version.zip"
$temp = "$zipPath.$([guid]::NewGuid()).tmp"
try {
  $archive = [IO.Compression.ZipFile]::Open($temp, 'Create')
  try {
    foreach ($file in @($installer, $evidence.FullName)) {
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file, [IO.Path]::GetFileName($file), 'NoCompression')
    }
    $texts = [ordered]@{
      'windows-release-e2e.ps1' = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-release-e2e.ps1'))
      'check.ps1' = $launcher.Replace('__INSTALLER__', $name).Replace('__HASH__', $hash)
      '읽어보기.md' = $guide
    }
    if ($report.packageVerification.workerSha256) {
      $pins = [ordered]@{
        installer = $hash
        worker = $report.packageVerification.workerSha256
        app = $report.packageVerification.appSha256
      }
      foreach ($digest in $pins.Values) {
        if ($digest -cnotmatch '^[a-f0-9]{64}$') { throw "점검 도구에 사용할 파일 지문이 올바르지 않습니다." }
      }
      $template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-desktop-check.template.html'))
      $rules = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../webapp/shared/windows-evidence.mjs')) -replace '(?m)^export function ', 'function '
      $signature = if ($report.packageVerification.installerSignature -eq 'Valid') { '유효' } elseif ($report.packageVerification.installerSignature -eq 'NotSigned') { '미서명' } else { '확인 필요' }
      $texts['check-desktop.html'] = $template.Replace('__VERSION__', $version).Replace('__SIGNATURE__', $signature).Replace('__PINNED__', ($pins | ConvertTo-Json -Compress)).Replace('__EVIDENCE_RULES__', $rules)
      $texts['읽어보기.md'] += [Environment]::NewLine + '데스크톱 설치 시험 후 check-desktop.html을 열고 시험 폴더를 선택하세요. 다른 PC에서 실제로 설치했는지는 담당자가 최종 확인합니다.'
    }
    $launchers = [ordered]@{
      '설치 전 점검.cmd' = ''
      '전체 설치 시험.cmd' = ' -InstallTest'
      '데스크톱 설치 시험.cmd' = ' -InstallTest -DesktopOnly'
    }
    foreach ($entry in $launchers.GetEnumerator()) {
      $batch = [IO.StreamWriter]::new($archive.CreateEntry($entry.Key).Open(), [Text.Encoding]::ASCII)
      try {
        $command = $batchTemplate.Replace('__OPTIONS__', $entry.Value)
        $batch.Write(($command -replace '\r?\n', "`r`n") + "`r`n")
      } finally { $batch.Dispose() }
    }
    foreach ($key in $texts.Keys) {
      $writer = [IO.StreamWriter]::new($archive.CreateEntry($key).Open(), [Text.UTF8Encoding]::new($true))
      try { $writer.Write($texts[$key]) } finally { $writer.Dispose() }
    }
  } finally { $archive.Dispose() }
  [IO.File]::Move($temp, $zipPath)
  $zipPath
} finally {
  if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
}
