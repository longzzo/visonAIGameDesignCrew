[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$InstallerPath,
  [int]$Port = 0,
  [string]$ReportPath = "",
  [ValidatePattern("^[0-9a-fA-F]{64}$")]
  [string]$ExpectedInstallerSha256,
  [switch]$DesktopOnly,
  [switch]$PreflightOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Net.Http

if ($env:OS -ne "Windows_NT") {
  throw "Windows 설치 E2E는 Windows에서만 실행할 수 있습니다."
}

# electron-builder는 app.visionengine.desktop의 NSIS 등록에 이 GUID를 사용한다.
$nsisAppGuid = "20867c24-0675-5053-bc1c-9fc759208847"
$registrationPaths = @(
  "HKCU:\Software\$nsisAppGuid",
  "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$nsisAppGuid",
  "HKLM:\Software\$nsisAppGuid",
  "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$nsisAppGuid",
  "HKLM:\Software\WOW6432Node\$nsisAppGuid",
  "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\$nsisAppGuid"
)
$registeredInstallations = $registrationPaths | Where-Object { Test-Path -LiteralPath $_ }
$existingInstalledApp = Join-Path ([Environment]::GetFolderPath("LocalApplicationData")) "Programs\Vision Engine\Vision Engine.exe"
$resolvedInstaller = (Resolve-Path -LiteralPath $InstallerPath).Path
if ([IO.Path]::GetExtension($resolvedInstaller) -ne ".exe" -or !(Test-Path -LiteralPath $resolvedInstaller -PathType Leaf)) {
  throw "NSIS .exe 설치 파일이 필요합니다."
}

$folders = @([Environment]::GetFolderPath("DesktopDirectory"), [Environment]::GetFolderPath("CommonDesktopDirectory")) | Where-Object { $_ }
$shortcutFolders = @($folders) + @([Environment]::GetFolderPath("Programs"), [Environment]::GetFolderPath("CommonPrograms"))
$shortcutPaths = @($shortcutFolders | Where-Object { $_ } | ForEach-Object { Join-Path $_ "Vision Engine.lnk" })
$existingShortcuts = @($shortcutPaths | Where-Object { Test-Path -LiteralPath $_ })
$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$activeAppPids = @(Get-Process -Name "Vision Engine" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
$blockers = @(
  if ($activeAppPids.Count) { "실행 중인 Vision Engine이 있습니다. 별도의 Windows 시험 환경을 사용하세요." }
  if ($registeredInstallations -or (Test-Path -LiteralPath $existingInstalledApp)) { "기존 Vision Engine 설치가 있습니다." }
  if ($existingShortcuts.Count) { "기존 Vision Engine 바로가기가 있습니다." }

)
$installerSha256 = (Get-FileHash -LiteralPath $resolvedInstaller -Algorithm SHA256).Hash.ToLowerInvariant()
if ($ExpectedInstallerSha256 -and $ExpectedInstallerSha256 -ne $installerSha256) {
  $blockers += "설치 파일 SHA-256이 배포 보고서와 다릅니다."
}
$desktopReady = $blockers.Count -eq 0
if (!$node -and (!$DesktopOnly -or $PreflightOnly)) { $blockers += "작업 PC 도구 검증에 사용할 Node.js 실행 파일이 없습니다." }
if ($PreflightOnly) {
  # 실행 파일이나 npm 명령 래퍼의 존재만 확인한다. 도구 실행·계정 조회는 하지 않는다.
  $pathTools = [ordered]@{ node = [bool]$node }
  foreach ($tool in @("ollama", "openclaw", "codex", "claude")) {
    $pathTools[$tool] = [bool](Get-Command -Name "$tool.exe","$tool.cmd","$tool.bat","$tool.ps1" -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1)
  }
  $json = [pscustomobject]@{
    pathTools = $pathTools
    stage = "preflight"; readyForDesktopTest = $desktopReady; workerNodeAvailable = [bool]$node; readyForInstallTest = ($blockers.Count -eq 0)
    installer = $resolvedInstaller; installerSha256 = $installerSha256
    expectedInstallerSha256 = $ExpectedInstallerSha256
    existingShortcuts = $existingShortcuts; activeAppPids = $activeAppPids
    blockers = $blockers; installerExecuted = $false
  } | ConvertTo-Json -Depth 3
  if ($ReportPath) {
    $destination = [IO.Path]::GetFullPath($ReportPath)
    if ([IO.Path]::GetExtension($destination) -ne ".json") { throw "사전 점검 보고서는 .json 파일 경로를 지정하세요." }
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination))
    [IO.File]::WriteAllText($destination, $json, [Text.UTF8Encoding]::new($false))
  }
  $json
  return
}
if ($blockers.Count) { throw ($blockers -join " ") }

$tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$runRoot = [IO.Path]::GetFullPath((Join-Path $tempBase ("vision-engine-release-e2e-" + [guid]::NewGuid().ToString("N"))))
if (-not $runRoot.StartsWith($tempBase, [StringComparison]::OrdinalIgnoreCase) -or $runRoot -eq $tempBase) {
  throw "E2E 임시 경로 안전 검사에 실패했습니다: $runRoot"
}

$installDir = Join-Path $runRoot "app"
$userDataDir = Join-Path $runRoot "user-data"
$appExe = Join-Path $installDir "Vision Engine.exe"
$testDataRoot = Join-Path $userDataDir "vision-engine-data"
$testProjectDir = Join-Path $testDataRoot "workspace\projects\e2e-deck"
$Port = if ($Port -ge 1024 -and $Port -le 65535) { $Port } else { Get-Random -Minimum 52000 -Maximum 62000 }
$baseUrl = "http://127.0.0.1:$Port"
$appProcess = $null
$uninstaller = $null
$uninstallVerified = $false
$installedShortcut = $null
$projectMarker = Join-Path $testProjectDir "project.json"
$projectHashBeforeRemoval = $null
$startedAt = Get-Date
$report = $null
$resolvedReport = ""
$installSeconds = 0
$startupSeconds = 0
$deckSeconds = 0
$backupSeconds = 0
$recoverySeconds = 0
$uninstallSeconds = 0

function Wait-Readiness([datetime]$Deadline) {
  $lastError = ""
  while ((Get-Date) -lt $Deadline) {
    try {
      return Invoke-RestMethod -Uri "$baseUrl/api/readiness" -TimeoutSec 10
    } catch {
      $lastError = $_.Exception.Message
      Start-Sleep -Seconds 2
    }
  }
  throw "준비 API 시간 초과: $lastError"
}

function Get-TestRuntime([int]$RuntimePort, [Diagnostics.Process]$App) {
  $listener = Get-NetTCPConnection -LocalAddress "127.0.0.1" -LocalPort $RuntimePort -State Listen -ErrorAction Stop
  $process = Get-Process -Id $listener.OwningProcess -ErrorAction Stop
  # 종료 및 재생성 사이에도 같은 프로세스를 가리키도록 핸들을 먼저 확보한다.
  $null = $process.Handle
  $details = Get-CimInstance Win32_Process -Filter "ProcessId=$($process.Id)" -ErrorAction Stop
  if ($App.HasExited -or $process.HasExited -or $process.Path -ne $App.Path -or $details.ParentProcessId -ne $App.Id) {
    throw "시험 포트의 서버가 이번에 실행한 앱의 자식 프로세스가 아닙니다."
  }
  return $process
}

function Test-RemovalState([string]$Exe, [string[]]$Links, [string]$Marker, [string]$ExpectedHash, [string[]]$UninstallKeys) {
  $afterHash = if (Test-Path -LiteralPath $Marker -PathType Leaf) { (Get-FileHash -LiteralPath $Marker -Algorithm SHA256).Hash.ToLowerInvariant() }
  $preserved = $null -ne $afterHash -and $afterHash -eq $ExpectedHash
  return [ordered]@{
    executableRemoved = !(Test-Path -LiteralPath $Exe)
    shortcutRemoved = @($Links | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 0
    uninstallRegistrationRemoved = @($UninstallKeys | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 0
    projectFilePreserved = $preserved
    projectSha256Before = $ExpectedHash.ToLowerInvariant()
    projectSha256After = $afterHash
  }
}

function Stop-TestProcesses {
  if (-not (Test-Path -LiteralPath $appExe)) { return }
  Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -eq $appExe } |
    Stop-Process -Force -ErrorAction SilentlyContinue
}

function Wait-StartupWindows([string]$ExpectedExe, [datetime]$Deadline) {
  $splash = $null
  while ((Get-Date) -lt $Deadline) {
    $windows = Get-Process -Name "Vision Engine" -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -eq $ExpectedExe -and $_.MainWindowHandle -ne 0 }
    foreach ($window in $windows) {
      $title = $window.MainWindowTitle
      if ($title -like "*준비 중*") { $splash = $title }
      if ($title -like "*스튜디오*") {
        if (!$splash) { throw "스튜디오가 열렸지만 별도 준비 창을 관측하지 못했습니다." }
        return [pscustomobject]@{ Splash = $splash; Studio = $title; Process = $window }
      }
    }
    Start-Sleep -Milliseconds 50
  }
  throw "바로가기 실행 후 스튜디오 본창을 확인할 수 없습니다."
}

function Start-InstalledShortcut([string[]]$DesktopFolders, [string]$ExpectedExe) {
  $shell = New-Object -ComObject WScript.Shell
  foreach ($folder in $DesktopFolders) {
    $link = Join-Path $folder "Vision Engine.lnk"
    if (!(Test-Path -LiteralPath $link -PathType Leaf)) { continue }
    $target = $shell.CreateShortcut($link).TargetPath
    if ($target -ne $ExpectedExe) { continue }
    Start-Process -FilePath $link
    return $link
  }
  throw "설치된 앱을 가리키는 바탕화면 바로가기를 찾을 수 없습니다."
}

try {
  New-Item -ItemType Directory -Path $runRoot -Force | Out-Null
  Write-Host "[E2E] 임시 설치 시작: $installDir"
  $phaseStartedAt = Get-Date
  $installer = Start-Process -FilePath $resolvedInstaller -ArgumentList @("/S", "/D=$installDir") -WindowStyle Hidden -Wait -PassThru
  $installSeconds = [math]::Round(((Get-Date) - $phaseStartedAt).TotalSeconds, 2)
  if ($installer.ExitCode -ne 0) { throw "설치 프로그램 종료 코드: $($installer.ExitCode)" }
  if (-not (Test-Path -LiteralPath $appExe)) { throw "설치된 실행 파일을 찾지 못했습니다: $appExe" }
  Stop-TestProcesses

  $uninstaller = Get-ChildItem -LiteralPath $installDir -File -Filter "*ninstall*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $uninstaller) { throw "무인 제거 검증용 실행 파일을 찾지 못했습니다." }

  $env:VE_RUNTIME_PORT = [string]$Port
  $env:VE_USER_DATA_DIR = $userDataDir
  $env:VE_SKIP_OPENCLAW_SETUP = "1"
  $env:VE_SKIP_OPENCLAW_GATEWAY = "1"
  $env:VE_SKIP_DATA_MIGRATION = "1"
  $env:VE_DISABLE_UPDATES = "1"
  $env:ELECTRON_ENABLE_LOGGING = "1"

  New-Item -ItemType Directory -Path $testProjectDir -Force | Out-Null
  [IO.File]::WriteAllText(
    (Join-Path $testProjectDir "project.json"),
    '{"id":"e2e-deck","name":"릴리스 E2E"}',
    [Text.UTF8Encoding]::new($false)
  )

  Write-Host "[E2E] 격리 앱 실행 및 준비 상태 확인: $baseUrl"
  $phaseStartedAt = Get-Date
  $installedShortcut = Start-InstalledShortcut $folders $appExe
  $startup = Wait-StartupWindows $appExe ((Get-Date).AddSeconds(120))
  $appProcess = $startup.Process
  $observedTitle = $startup.Studio
  $readiness = Wait-Readiness ((Get-Date).AddSeconds(120))
  $startupSeconds = [math]::Round(((Get-Date) - $phaseStartedAt).TotalSeconds, 2)
  if ($readiness.ok -ne $true -or $readiness.desktop -ne $true) { throw "데스크톱 준비 상태가 올바르지 않습니다." }
  $null = Get-TestRuntime $Port $appProcess
  if ($readiness.codex.installed -ne $true) { throw "설치본에 Codex 네이티브 실행 파일이 없습니다." }

  Write-Host "[E2E] 설치본 출시 보좌·Windows 작업 PC 도구 검증"
  $release = Invoke-RestMethod -Uri "$baseUrl/api/steam-release?project=e2e-deck" -TimeoutSec 30
  if (!$release.ok -or @($release.candidates).Count -ne 0 -or @($release.builds).Count -ne 0) {
    throw "새 프로젝트의 출시 후보 상태가 올바르지 않습니다."
  }
  $workerTool = Join-Path $runRoot "windows-build-worker.mjs"
  Invoke-WebRequest -Uri "$baseUrl/api/build-workers?project=e2e-deck&tool=win-worker" -UseBasicParsing -TimeoutSec 30 -OutFile $workerTool
  $shippedWorker = Join-Path $installDir "resources\vision-engine\webapp\dist-server\windows-build-worker.mjs"
  $workerSha = (Get-FileHash -LiteralPath $workerTool -Algorithm SHA256).Hash.ToLowerInvariant()
  $shippedSha = (Get-FileHash -LiteralPath $shippedWorker -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($workerSha -ne $shippedSha) {
    throw "내려받은 작업 PC 도구가 설치본과 다릅니다."
  }
  $workerReport = [ordered]@{ standalone = $false; sha256 = $workerSha; shippedSha256 = $shippedSha }
  if (!$DesktopOnly) {
    $workerFixture = Join-Path $runRoot "EmberkeeperFirstRoom"
    foreach ($directory in @("Assets", "Packages", "ProjectSettings")) {
      New-Item -ItemType Directory -Path (Join-Path $workerFixture $directory) -Force | Out-Null
    }
    Set-Content -LiteralPath (Join-Path $workerFixture "ProjectSettings\ProjectVersion.txt") -Value "m_EditorVersion: 6000.3.10f1" -Encoding ascii
    $inspection = & $node.Source $workerTool inspect $workerFixture
    if ($LASTEXITCODE -ne 0) { throw "내려받은 작업 PC 도구를 실행할 수 없습니다." }
    $inspected = ($inspection -join "`n") | ConvertFrom-Json
    if ($inspected.unity -ne "6000.3.10f1" -or $inspected.sourceSha256 -notmatch "^[a-f0-9]{64}$") {
      throw "내려받은 작업 PC 도구의 검사 결과가 올바르지 않습니다."
    }
    $workerReport.standalone = $true
    $workerReport.unity = $inspected.unity
    $workerReport.sourceSha256 = $inspected.sourceSha256
  }

  Write-Host "[E2E] 설치본 PDF·PPTX 발표자료 렌더링 검증"
  $phaseStartedAt = Get-Date
  $deckPayload = @{
    projectId = "e2e-deck"
    formats = @("html", "pdf", "pptx")
    markdown = "---`nmarp: true`npaginate: true`n---`n`n# Vision Engine`n`n설치본 발표자료 렌더링 검증`n`n---`n`n## 결과`n`n- HTML`n- PDF`n- PPTX"
  } | ConvertTo-Json -Depth 5
  $deck = Invoke-RestMethod -Uri "$baseUrl/api/deck/render" -Method Post -ContentType "application/json" -Body $deckPayload -TimeoutSec 240
  if ($deck.ok -ne $true -or @($deck.errors).Count -ne 0) {
    throw "설치본 발표자료 렌더링 실패: $(@($deck.errors) -join ' / ')"
  }
  $deckDir = Join-Path $testProjectDir "deck"
  foreach ($expected in @(
    @{ Name = "deck.html"; Magic = "<!doc" },
    @{ Name = "deck.pdf"; Magic = "%PDF-" },
    @{ Name = "deck.pptx"; Magic = "PK" }
  )) {
    $deckFile = Join-Path $deckDir $expected.Name
    if (-not (Test-Path -LiteralPath $deckFile) -or (Get-Item -LiteralPath $deckFile).Length -le 1KB) {
      throw "설치본 발표자료 파일이 없거나 너무 작습니다: $($expected.Name)"
    }
    $stream = [IO.File]::OpenRead($deckFile)
    try {
      $buffer = [byte[]]::new($expected.Magic.Length)
      [void]$stream.Read($buffer, 0, $buffer.Length)
      $actualMagic = [Text.Encoding]::ASCII.GetString($buffer)
    } finally {
      $stream.Dispose()
    }
    if ($actualMagic -ne $expected.Magic) { throw "설치본 발표자료 시그니처 오류: $($expected.Name)" }
  }
  $deckSeconds = [math]::Round(((Get-Date) - $phaseStartedAt).TotalSeconds, 2)
  $originalPdf = Join-Path $deckDir "deck.pdf"
  $pdfBeforeBackup = (Get-FileHash -LiteralPath $originalPdf -Algorithm SHA256).Hash.ToLowerInvariant()

  Write-Host "[E2E] 전체 프로젝트 백업·비파괴 복원 검증"
  $phaseStartedAt = Get-Date
  $backupStatus = Invoke-RestMethod -Uri "$baseUrl/api/backup/status" -TimeoutSec 30
  if ($backupStatus.ok -ne $true -or $backupStatus.projects -ne 1 -or $backupStatus.files -lt 4) {
    throw "백업 상태가 올바르지 않습니다."
  }
  $backupFile = Join-Path $runRoot "release-e2e.vebackup"
  Invoke-WebRequest -Uri "$baseUrl/api/backup/export" -OutFile $backupFile -UseBasicParsing -TimeoutSec 120
  if (-not (Test-Path -LiteralPath $backupFile) -or (Get-Item -LiteralPath $backupFile).Length -le 100) {
    throw "설치본에서 백업 파일을 만들지 못했습니다."
  }
  $backupClient = [Net.Http.HttpClient]::new()
  try {
    $backupContent = [Net.Http.ByteArrayContent]::new([IO.File]::ReadAllBytes($backupFile))
    $backupContent.Headers.ContentType = [Net.Http.Headers.MediaTypeHeaderValue]::new("application/vnd.vision-engine.backup")
    $backupResponse = $backupClient.PostAsync("$baseUrl/api/backup/import", $backupContent).GetAwaiter().GetResult()
    $backupBody = $backupResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    if (-not $backupResponse.IsSuccessStatusCode -or $backupBody.ok -ne $true -or @($backupBody.imported).Count -ne 1) {
      throw "설치본 백업 복원 실패: $($backupBody.error)"
    }
    $restoredId = [string]$backupBody.imported[0].id
    if ($restoredId -eq "e2e-deck" -or -not (Test-Path -LiteralPath (Join-Path $testDataRoot "workspace\projects\$restoredId\project.json"))) {
      throw "기존 프로젝트를 덮어쓰지 않는 복원본이 만들어지지 않았습니다."
    }
    $restoredPdf = Join-Path $testDataRoot "workspace\projects\$restoredId\deck\deck.pdf"
    $pdfAfterImport = (Get-FileHash -LiteralPath $restoredPdf -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($pdfAfterImport -ne $pdfBeforeBackup) { throw "백업에서 복원한 발표자료 PDF가 원본과 다릅니다." }
  } finally {
    $backupClient.Dispose()
  }
  $backupSeconds = [math]::Round(((Get-Date) - $phaseStartedAt).TotalSeconds, 2)

  $head = Invoke-WebRequest -Uri "$baseUrl/" -Method Head -UseBasicParsing -TimeoutSec 15
  foreach ($header in @("Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options", "Permissions-Policy")) {
    if (-not $head.Headers[$header]) { throw "보안 응답 헤더가 없습니다: $header" }
  }

  $client = [Net.Http.HttpClient]::new()
  try {
    $hostAttack = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get, "$baseUrl/api/readiness")
    $hostAttack.Headers.Host = "attacker.example"
    $hostResponse = $client.SendAsync($hostAttack).GetAwaiter().GetResult()
    if ([int]$hostResponse.StatusCode -ne 403) { throw "악성 Host 헤더가 차단되지 않았습니다: $([int]$hostResponse.StatusCode)" }

    $originAttack = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, "$baseUrl/api/readiness")
    $originAttack.Headers.Host = "127.0.0.1:$Port"
    $originAttack.Headers.Add("Origin", "https://attacker.example")
    $originAttack.Content = [Net.Http.StringContent]::new("{}", [Text.Encoding]::UTF8, "application/json")
    $originResponse = $client.SendAsync($originAttack).GetAwaiter().GetResult()
    if ([int]$originResponse.StatusCode -ne 403) { throw "외부 Origin 쓰기 요청이 차단되지 않았습니다: $([int]$originResponse.StatusCode)" }
  } finally {
    $client.Dispose()
  }

  Write-Host "[E2E] 내장 Studio 런타임 비정상 종료·자동 복구 검증"
  $phaseStartedAt = Get-Date
  $originalRuntime = Get-TestRuntime $Port $appProcess
  $originalRuntime.Kill()
  $downObserved = $false
  $downDeadline = (Get-Date).AddSeconds(15)
  while ((Get-Date) -lt $downDeadline) {
    try {
      Invoke-RestMethod -Uri "$baseUrl/api/readiness" -TimeoutSec 1 | Out-Null
      Start-Sleep -Milliseconds 300
    } catch {
      $downObserved = $true
      break
    }
  }
  if (-not $downObserved) { throw "Studio 런타임 종료 상태를 관측하지 못했습니다." }
  $readinessAfterRecovery = Wait-Readiness ((Get-Date).AddSeconds(120))
  $recoveredRuntime = Get-TestRuntime $Port $appProcess
  if ($readinessAfterRecovery.ok -ne $true -or !$originalRuntime.HasExited -or $recoveredRuntime.Id -eq $originalRuntime.Id) {
    throw "Studio 런타임 자동 복구에 실패했습니다."
  }
  $recoverySeconds = [math]::Round(((Get-Date) - $phaseStartedAt).TotalSeconds, 2)
  $pdfAfterRecovery = (Get-FileHash -LiteralPath $originalPdf -Algorithm SHA256).Hash.ToLowerInvariant()
  $restoredPdfAfterRecovery = (Get-FileHash -LiteralPath $restoredPdf -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($pdfAfterRecovery -ne $pdfBeforeBackup -or $restoredPdfAfterRecovery -ne $pdfBeforeBackup) {
    throw "런타임 복구 후 원래 프로젝트 또는 복원한 프로젝트의 발표자료가 다릅니다."
  }

  Write-Host "[E2E] 단일 인스턴스 검증"
  $second = Start-Process -FilePath $appExe -ArgumentList "--disable-gpu" -PassThru
  if (-not $second.WaitForExit(15000)) {
    Stop-Process -Id $second.Id -Force -ErrorAction SilentlyContinue
    throw "두 번째 실행 프로세스가 15초 안에 종료되지 않았습니다."
  }
  if ($appProcess.HasExited) { throw "두 번째 실행 뒤 기존 앱이 종료되었습니다." }
  $readinessAfterSecondLaunch = Wait-Readiness ((Get-Date).AddSeconds(30))

  $projectHashBeforeRemoval = (Get-FileHash -LiteralPath $projectMarker -Algorithm SHA256).Hash
  $report = [ordered]@{
    ok = !$DesktopOnly
    scope = if ($DesktopOnly) { "desktop-only" } else { "full" }
    installer = $resolvedInstaller
    installerSha256 = $installerSha256
    installedExecutable = $appExe
    runningAppSha256 = (Get-FileHash -LiteralPath $appProcess.Path -Algorithm SHA256).Hash.ToLowerInvariant()
    desktopShortcut = $installedShortcut
    observedSplashTitle = $startup.Splash
    observedWindowTitle = $observedTitle
    runtimePort = $Port
    desktop = [bool]$readinessAfterSecondLaunch.desktop
    codexInstalled = [bool]$readinessAfterSecondLaunch.codex.installed
    codexAuthenticated = [bool]$readinessAfterSecondLaunch.codex.authenticated
    securityHeaders = $true
    hostileHostBlocked = $true
    hostileOriginBlocked = $true
    singleInstance = $true
    deckFormats = @("html", "pdf", "pptx")
    steamReleaseAvailable = $true
    downloadedWindowsWorker = $workerReport
    backupRoundTrip = $true
    projectPdf = [ordered]@{ beforeBackup = $pdfBeforeBackup; afterImport = $pdfAfterImport
      afterRecovery = $pdfAfterRecovery; restoredAfterRecovery = $restoredPdfAfterRecovery }
    runtimeAutoRecovery = $true
    runtimeProcesses = [ordered]@{ app = $appProcess.Id; before = $originalRuntime.Id; after = $recoveredRuntime.Id }
    timings = [ordered]@{
      installSeconds = $installSeconds
      startupSeconds = $startupSeconds
      deckSeconds = $deckSeconds
      backupSeconds = $backupSeconds
      runtimeRecoverySeconds = $recoverySeconds
    }
  }

  if (-not $ReportPath) {
    $reportName = if ($DesktopOnly) { "windows-desktop-report.json" } else { "windows-e2e-report.json" }
    $ReportPath = Join-Path (Split-Path -Parent $resolvedInstaller) $reportName
  }
  $resolvedReport = [IO.Path]::GetFullPath($ReportPath)
} finally {
  Stop-TestProcesses
  Start-Sleep -Seconds 2
  if ($uninstaller -and (Test-Path -LiteralPath $uninstaller.FullName)) {
    Write-Host "[E2E] 무인 제거 검증"
    $phaseStartedAt = Get-Date
    $remove = Start-Process -FilePath $uninstaller.FullName -ArgumentList "/S" -WindowStyle Hidden -Wait -PassThru
    if ($remove.ExitCode -ne 0) { throw "제거 프로그램 종료 코드: $($remove.ExitCode)" }
    $deadline = (Get-Date).AddSeconds(30)
    while ((Test-Path -LiteralPath $appExe) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 1 }
    if ($null -ne $report) {
      do {
        $uninstallKeys = @($registrationPaths | Where-Object { $_ -like '*\Uninstall\*' })
        $state = Test-RemovalState $appExe $shortcutPaths $projectMarker $projectHashBeforeRemoval $uninstallKeys
        $uninstallVerified = $state.executableRemoved -and $state.shortcutRemoved -and $state.projectFilePreserved -and $state.uninstallRegistrationRemoved
        if ($uninstallVerified -or (Get-Date) -ge $deadline) { break }
        Start-Sleep -Milliseconds 200
      } while ($true)
      $report["removalState"] = $state
      if (!$uninstallVerified) { throw "제거 후 실행 파일·바로가기·프로젝트 파일 대조 실패: $($state | ConvertTo-Json -Compress)" }
    }
    $uninstallSeconds = [math]::Round(((Get-Date) - $phaseStartedAt).TotalSeconds, 2)
  }
  Stop-TestProcesses
  if (Test-Path -LiteralPath $runRoot) {
    $full = [IO.Path]::GetFullPath($runRoot)
    if ($full.StartsWith($tempBase, [StringComparison]::OrdinalIgnoreCase) -and $full -ne $tempBase) {
      Remove-Item -LiteralPath $full -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

if (-not $uninstallVerified) { throw "제거 검증이 완료되지 않았습니다." }
$report["uninstallVerified"] = $true
$report["timings"]["uninstallSeconds"] = $uninstallSeconds
$report["elapsedSeconds"] = [math]::Round(((Get-Date) - $startedAt).TotalSeconds, 2)
New-Item -ItemType Directory -Path (Split-Path -Parent $resolvedReport) -Force | Out-Null
$reportJson = $report | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText($resolvedReport, $reportJson, [Text.UTF8Encoding]::new($false))
$report | ConvertTo-Json -Depth 5
Write-Host "[E2E] 설치·실행·백업·보안·단일 인스턴스·제거 검증 통과"
