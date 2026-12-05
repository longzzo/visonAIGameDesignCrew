import crypto from "node:crypto";
import { identity } from "./build-identity.mjs";
import { inspectOfficeModel } from "../../webapp/shared/office-model-evidence.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const root = path.resolve(desktop, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf-8"));
const outputArg = process.argv.find(value => value.startsWith("--output="));
const output = outputArg ? path.resolve(outputArg.slice("--output=".length)) : path.join(desktop, "dist-installer");
const unpacked = path.join(output, "win-unpacked");
const appExe = path.join(unpacked, "Vision Engine.exe");
const installer = path.join(output, `VisionEngine-Setup-${pkg.version}.exe`);
const blockmap = `${installer}.blockmap`;
const latest = path.join(output, "latest.yml");
const errors = [];
const warnings = [];
const require = createRequire(import.meta.url);
const { extractFile, listPackage } = require("@electron/asar");
const hash = (algorithm, file, encoding = "hex") => crypto.createHash(algorithm).update(fs.readFileSync(file)).digest(encoding);
const secretFindings = [];

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(file, out);
    else if (entry.isFile()) out.push(file);
  }
  return out;
}

function secretScan(file, displayName, suppliedContent = null) {
  const forbiddenName = /(^|[\\/])(?:\.env(?:\.[^\\/]+)?|auth-profiles\.json|credentials\.json|openclaw\.sqlite)$/i;
  if (forbiddenName.test(displayName)) secretFindings.push(`${displayName}: 배포 금지 파일명`);
  const textExtensions = new Set([".cjs", ".map", ".csv", ".html", ".js", ".json", ".md", ".mjs", ".txt", ".yaml", ".yml"]);
  if (!textExtensions.has(path.extname(displayName).toLowerCase())) return;
  const content = suppliedContent ?? (file ? fs.readFileSync(file) : null);
  if (!content) return;
  const text = content.toString("utf-8");
  const pathText = displayName.endsWith("/design-intel/data/stacks/avalonia.csv")
    ? text.replace('C:\\Users\\data\\config.json', '') : text;
  if (/\b[A-Z]:[\\/]+(?:Users[\\/]+(?!Public[\\/])[^\\/\s"<>]+[\\/]|[^"'\s]{0,150}vision-engine[\\/]+vision-engine\b|ObsidianVault\b)/i.test(pathText)) {
    secretFindings.push(displayName + ": 사용자·개발 PC 절대 경로");
  }
  const patterns = [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/,
    /\bghp_[A-Za-z0-9]{20,}\b/,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
    /\bnvapi-[A-Za-z0-9_-]{16,}\b/,
    /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bAIza[0-9A-Za-z_-]{32,}\b/,
  ];
  if (patterns.some((pattern) => pattern.test(text))) secretFindings.push(`${displayName}: 비밀값 패턴`);
}

for (const file of [
  appExe,
  installer,
  blockmap,
  latest,
  path.join(unpacked, "resources", "app.asar"),
  path.join(unpacked, "LICENSE.electron.txt"),
  path.join(unpacked, "LICENSES.chromium.html"),
]) {
  if (!fs.existsSync(file)) errors.push(`패키지 파일 없음: ${path.relative(root, file)}`);
}
const legalSources = new Map([
  ["EULA.txt", path.join(desktop, "EULA.txt")],
  ["PRIVACY.md", path.join(root, "PRIVACY.md")],
  ["SECURITY.md", path.join(root, "SECURITY.md")],
  ["THIRD-PARTY-NOTICES.md", path.join(root, "THIRD-PARTY-NOTICES.md")],
]);
for (const [relative, source] of legalSources) {
  const packaged = path.join(unpacked, "resources", "legal", relative);
  if (!fs.existsSync(packaged)) errors.push(`설치 리소스 법적 문서 없음: ${relative}`);
  else if (!fs.existsSync(source) || hash("sha256", source) !== hash("sha256", packaged)) errors.push(`설치 리소스 법적 문서 불일치: ${relative}`);
}

const sourceProduct = path.join(root, "config", "product.json");
const packagedProduct = path.join(unpacked, "resources", "vision-engine", "config", "product.json");
if (!fs.existsSync(packagedProduct)) errors.push("설치 리소스 제품 메타데이터 없음: config/product.json");
else if (hash("sha256", sourceProduct) !== hash("sha256", packagedProduct)) errors.push("설치 리소스 제품 메타데이터가 소스와 다름");

if (fs.existsSync(latest)) {
  const manifest = fs.readFileSync(latest, "utf-8");
  if (!manifest.includes(`version: ${pkg.version}`)) errors.push("latest.yml 버전이 패키지 버전과 다름");
  if (!manifest.includes(path.basename(installer))) errors.push("latest.yml에 설치 파일이 없음");
  if (fs.existsSync(installer)) {
    const expectedSha512 = hash("sha512", installer, "base64");
    const declaredSha512 = manifest.match(/^sha512:\s*(\S+)\s*$/m)?.[1] || "";
    const declaredSize = Number(manifest.match(/^\s*size:\s*(\d+)\s*$/m)?.[1] || 0);
    if (declaredSha512 !== expectedSha512) errors.push("latest.yml SHA-512가 설치 파일과 다름");
    if (declaredSize !== fs.statSync(installer).size) errors.push("latest.yml 파일 크기가 설치 파일과 다름");
  }
}

const appAsar = path.join(unpacked, "resources", "app.asar");
if (fs.existsSync(appAsar)) {
  const contents = listPackage(appAsar);
  if (!contents.some((entry) => entry.replaceAll("\\", "/").includes("node_modules/electron-updater"))) errors.push("app.asar에 electron-updater가 포함되지 않음");
  if (!contents.some((entry) => entry.replaceAll("\\", "/").replace(/^\/+/, "") === "update-backup.cjs")) errors.push("app.asar에 업데이트 전 백업 모듈이 포함되지 않음");
  const mainSource = extractFile(appAsar, "main.cjs").toString("utf-8");
  const preloadSource = extractFile(appAsar, "preload.cjs").toString("utf-8");
  for (const name of ["main.cjs", "gemini.cjs", "preload.cjs", "settings.html"]) {
    if (!extractFile(appAsar, name).equals(fs.readFileSync(path.join(desktop, name)))) {
      errors.push(`app.asar가 현재 소스와 다름: ${name}`);
    }
  }
  const packagedUpdateBackup = extractFile(appAsar, "update-backup.cjs");
  const sourceUpdateBackup = fs.readFileSync(path.join(desktop, "update-backup.cjs"));
  if (crypto.createHash("sha256").update(packagedUpdateBackup).digest("hex") !== crypto.createHash("sha256").update(sourceUpdateBackup).digest("hex")) {
    errors.push("app.asar 업데이트 전 백업 모듈이 소스와 다름");
  }
  for (const marker of ["VE_RUN_SECRET_AUDIT_ONLY", "ve:auditOpenClawSecrets", "runNodeModule(script"]) {
    if (!mainSource.includes(marker)) errors.push(`시스템 상태센터 비밀정보 감사 마커 없음: ${marker}`);
  }
  for (const marker of ["createPreUpdateProjectBackup", "autoInstallOnAppQuit = false", 'status: "backup-error"']) {
    if (!mainSource.includes(marker)) errors.push(`업데이트 전 자동 백업 마커 없음: ${marker}`);
  }
  if (!preloadSource.includes("auditOpenClawSecrets")) errors.push("시스템 상태센터 감사 preload 브리지 없음");
  for (const entry of contents) {
    const normalized = entry.replaceAll("\\", "/").replace(/^\/+/, "");
    const displayName = `app.asar/${normalized}`;
    if (normalized.startsWith("node_modules/")) secretScan("", displayName);
    else if (path.extname(normalized)) secretScan("", displayName, extractFile(appAsar, normalized));
  }
}

const resources = path.join(unpacked, "resources");
// 빌드 성공 기록만으로 오래된 설치본을 현재 변경의 검증 결과로 오인하지 않는다.
for (const directory of ["dist", "dist-server"]) {
  const sourceRoot = path.join(root, "webapp", directory);
  const sourceFiles = walkFiles(sourceRoot);
  if (!sourceFiles.length) errors.push(`비교할 현재 빌드가 없음: webapp/${directory}`);
  for (const source of sourceFiles) {
    const relative = path.relative(sourceRoot, source);
    const packaged = path.join(resources, "vision-engine", "webapp", directory, relative);
    if (!fs.existsSync(packaged) || hash("sha256", source) !== hash("sha256", packaged)) {
      errors.push(`패키지가 현재 빌드와 다름: webapp/${directory}/${relative}`);
    }
  }
}
for (const directory of ["legal", "vision-engine/agents", "vision-engine/config", "vision-engine/scripts", "vision-engine/templates", "vision-engine/webapp/assets", "vision-engine/webapp/dist", "vision-engine/webapp/dist-server", "vision-engine/webapp/server", "vision-engine/webapp/public"]) {
  const base = path.join(resources, ...directory.split("/"));
  for (const file of walkFiles(base)) secretScan(file, path.relative(unpacked, file).replaceAll("\\", "/"));
}
if (secretFindings.length) errors.push(`설치본 비밀정보 유출 의심: ${secretFindings.slice(0, 8).join(" | ")}`);

const runtimeModules = path.join(resources, "vision-engine", "webapp", "node_modules");
const runtimeEntry = path.join(resources, "vision-engine", "webapp", "dist-server", "runtime.mjs");
const workerTool = path.join(path.dirname(runtimeEntry), "windows-build-worker.mjs");
if (!fs.existsSync(workerTool) || spawnSync(process.execPath, ["--check", workerTool], { windowsHide: true }).status !== 0) {
  errors.push("별도로 실행할 수 있는 Windows 작업 PC 도구가 설치본에 없음");
}
const requiredRuntimePackages = [
  "@marp-team/marp-cli", "@marp-team/marp-core", "@modelcontextprotocol/sdk", "@napi-rs/canvas",
  "@openai/codex-sdk", "connect", "pdfjs-dist", "sirv", "tesseract.js", "ws",
];
const browserOnlyPackages = ["@react-three/drei", "@react-three/fiber", "@react-three/postprocessing", "react", "react-dom", "three", "zustand"];
for (const name of requiredRuntimePackages) {
  if (!fs.existsSync(path.join(runtimeModules, ...name.split("/"), "package.json"))) errors.push(`데스크톱 런타임 필수 패키지 없음: ${name}`);
}
if (fs.existsSync(appExe)) {
  const fd = fs.openSync(appExe, "r");
  const header = Buffer.alloc(64);
  let machine = 0;
  try {
    if (fs.readSync(fd, header, 0, 64, 0) === 64 && header.toString("ascii", 0, 2) === "MZ") {
      const pe = header.readUInt32LE(0x3c);
      if (fs.readSync(fd, header, 0, 6, pe) === 6 && header.toString("hex", 0, 4) === "50450000") {
        machine = header.readUInt16LE(4);
      }
    }
  } finally { fs.closeSync(fd); }
  const native = ({
    0x8664: ["codex-win32-x64", "x86_64-pc-windows-msvc"],
    0xaa64: ["codex-win32-arm64", "aarch64-pc-windows-msvc"],
  })[machine];
  if (!native || !fs.existsSync(path.join(runtimeModules, "@openai", native[0], "vendor", native[1], "bin", "codex.exe"))) {
    errors.push("앱 아키텍처에 맞는 내장 Codex 실행 파일 없음");
  }
}
for (const name of browserOnlyPackages) {
  if (fs.existsSync(path.join(runtimeModules, ...name.split("/")))) errors.push(`브라우저 전용 패키지가 데스크톱 런타임에 중복 포함됨: ${name}`);
}
const runtimeFiles = walkFiles(runtimeModules);
const noticesPath = path.join(resources, "legal", "THIRD-PARTY-NOTICES.md");
const noticeRows = new Set((fs.existsSync(noticesPath) ? fs.readFileSync(noticesPath, "utf8") : "")
  .split(/\r?\n/).filter(line => line.startsWith("| ")).map(line => line.split(" | ").slice(0, 2).join(" | ")));
const bundledPackages = new Set();
for (const file of runtimeFiles) {
  if (!/\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(file.replaceAll("\\", "/"))) continue;
  const { name, version } = JSON.parse(fs.readFileSync(file, "utf8"));
  bundledPackages.add(name + "@" + version);
  if (!noticeRows.has("| " + name + " | " + version)) errors.push("런타임 제3자 고지 누락: " + name + "@" + version);
}
const runtimeBytes = runtimeFiles.reduce((sum, file) => sum + fs.statSync(file).size, 0);
if (!fs.existsSync(runtimeEntry)) {
  errors.push("데스크톱 Studio 런타임 엔트리 없음");
} else {
  const runtimeSource = fs.readFileSync(runtimeEntry, "utf-8");
  for (const marker of ["./plugin-sdk/secret-ref-runtime", "resolveOpenClawSecretInput", "OPENCLAW_GATEWAY_TOKEN"]) {
    if (!runtimeSource.includes(marker)) errors.push(`Gateway SecretRef 런타임 마커 없음: ${marker}`);
  }
}

let fuseOutput = "";
if (fs.existsSync(appExe)) {
  const fuseCli = path.join(desktop, "node_modules", "@electron", "fuses", "dist", "bin.js");
  const result = spawnSync(process.execPath, [fuseCli, "read", "--app", appExe], { encoding: "utf-8", windowsHide: true });
  fuseOutput = String(result.stdout || result.stderr || "");
  for (const line of [
    "RunAsNode is Disabled",
    "EnableCookieEncryption is Enabled",
    "EnableNodeOptionsEnvironmentVariable is Disabled",
    "EnableNodeCliInspectArguments is Disabled",
    "EnableEmbeddedAsarIntegrityValidation is Enabled",
    "OnlyLoadAppFromAsar is Enabled",
    "GrantFileProtocolExtraPrivileges is Disabled",
    "WasmTrapHandlers is Enabled",
  ]) if (!fuseOutput.includes(line)) errors.push(`Fuse 검증 실패: ${line}`);
}

function authenticodeStatus(file) {
  const pwshLookup = spawnSync("where.exe", ["pwsh.exe"], { encoding: "utf-8", windowsHide: true });
  const powershell = pwshLookup.status === 0 ? String(pwshLookup.stdout).split(/\r?\n/).find(Boolean) : "powershell.exe";
  const result = spawnSync(powershell, ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "(Get-AuthenticodeSignature -LiteralPath $env:VE_VERIFY_EXE).Status.ToString()"], {
    encoding: "utf-8", windowsHide: true, env: { ...process.env, VE_VERIFY_EXE: file },
  });
  return String(result.stdout || "Unknown").trim();
}

let signature = "Unknown";
let appSignature = "Unknown";
if (process.platform === "win32") {
  if (fs.existsSync(installer)) signature = authenticodeStatus(installer);
  if (fs.existsSync(appExe)) appSignature = authenticodeStatus(appExe);
  if (signature !== "Valid") warnings.push(`설치 파일 코드서명 상태: ${signature}`);
  if (appSignature !== "Valid") warnings.push(`앱 실행 파일 코드서명 상태: ${appSignature}`);
  if (process.argv.includes("--strict-signing") && (signature !== "Valid" || appSignature !== "Valid")) {
    errors.push("정식 배포에는 설치 파일과 앱 실행 파일의 유효한 Authenticode 서명이 필요함");
  }
}

let sha256 = "";
if (fs.existsSync(installer)) sha256 = hash("sha256", installer);
const village = path.join(resources, "vision-engine", "webapp", "dist", "office-village");
let officeMemorial = { fileMatches: false, commercialUseConfirmed: false };
try {
  const source = JSON.parse(fs.readFileSync(path.join(village, "memorial-source.json"), "utf8"));
  const sha256 = hash("sha256", path.join(village, "memorial.glb"));
  officeMemorial = inspectOfficeModel(source, sha256);
  if (!officeMemorial.fileMatches) errors.push("사무실 기념비 파일이 출처 기록과 다릅니다.");
} catch { warnings.push("사무실 기념비 출처 기록을 확인하지 못했습니다."); }
let buildIdentity;
try {
  const shell = name => extractFile(path.join(resources, "app.asar"), name);
  buildIdentity = JSON.parse(shell("build-identity.json"));
  const actual = identity(path.join(resources, "vision-engine"), pkg.version, shell);
  if (Object.keys(actual).some(key => actual[key] !== buildIdentity[key])) errors.push("빌드 식별자가 패키지 내용과 다릅니다.");
} catch { errors.push("패키지의 빌드 식별자를 대조할 수 없습니다."); }
const report = {
  buildIdentity,
  officeMemorial,
  ok: errors.length === 0,
  version: pkg.version,
  installer,
  bytes: fs.existsSync(installer) ? fs.statSync(installer).size : 0,
  sha256,
  appSha256: fs.existsSync(appExe) ? hash("sha256", appExe) : "",
  signature,
  appSignature,
  runtimeDependencies: { files: runtimeFiles.length, noticePackages: bundledPackages.size, bytes: runtimeBytes, requiredPackages: requiredRuntimePackages.length },
  secretScan: { ok: secretFindings.length === 0, findings: secretFindings.length },
  errors,
  warnings,
};
console.log(JSON.stringify(report, null, 2));
if (errors.length) process.exitCode = 1;
