import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";
import type { WindowsBuildReceipt } from "../shared/build-workers.ts";
import { packedSummary, packedHint } from "../shared/packed-files.ts";
import { duplicateAssetHelp } from "../shared/steam-release.ts";
import {
  preGeneratedEvidenceNote, buildOriginSummary, restrictedAssetSources, unconfirmedLicenseSources, missingLicenseNotes, INITIAL_STEAM_SCOPE, STEAM_ASSET_LICENSES, STEAM_ASSET_ORIGINS, STEAM_INVENTORY_SCOPE, STEAM_ASSET_STATES, STEAM_RULE_IDS,
  type SteamCandidate, type SteamCandidateView, type SteamPlaytest, type SteamRuleId, type SteamScope,
} from "../shared/steam-release.ts";
import { STEAM_SALES_REPORT_MAX_BYTES, type SteamOperations } from "../shared/steam-operations.ts";
import { listAssets } from "./asset-store.mjs";
import { listWindowsBuildReceipts, verifyWindowsBuildReceipt } from "./build-worker-api.ts";
import { designRecordsValid, designRequired, designView, readCurrentDesign, readDesignSnapshot, saveDesignReview } from "./steam-design.ts";
import { STEAM_DESIGN_LABELS } from "../shared/steam-design.ts";
import { listPlaytestSummaries, outsidePlaytestStatus, playtestEvidence } from "./playtest-api.ts";
import { reconcileSteamAssets } from "./steam-release-assets.ts";
import { checklistKey, kstInstant, reviewKey, steamCandidateView, STEAM_RULES } from "./steam-release-rules.ts";
import { acquireWorkspaceLease } from "./workspace-lease.mjs";
import { checkSteamPublication, previewSteamSales, recordSteamOperations, steamOperationsMarkdown, SteamOperationsError } from "./steam-operations.ts";
import type { SteamSupportLog } from "../shared/steam-support.ts";
import { initialSteamSupport, steamSupportMarkdown, updateSteamSupport } from "./steam-support.ts";
import type { MobileCandidate } from "../shared/mobile-release.ts";
import { createMobileCandidate, mobileCandidateView, MobileReleaseError, mobileReleaseMarkdown, updateMobileCandidate } from "./mobile-release.ts";

const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
class ReleaseError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ReleaseError(400, "출시 후보 입력을 확인하세요.");
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string, max: number, optional = false) {
  if (typeof value !== "string" || value.length > max || (!optional && !value.trim()) || /[\0\uFFFD]/.test(value)
    || /\b(?:sk-(?:proj-)?|ghp_|github_pat_|nvapi-|xox[baprs]-)[A-Za-z0-9_-]{12,}\b|authorization\s*[:=]\s*bearer/i.test(value)) {
    throw new ReleaseError(400, label + " 입력을 확인하세요. 기록에는 키나 인증 헤더를 입력하지 않습니다.");
  }
  return value.trim();
}
function normalizeScope(value: unknown): SteamScope {
  const scope = record(value);
  const appId = text(scope.appId, "Steam AppID", 10, true);
  if (appId && (!/^[1-9]\d{0,9}$/.test(appId) || Number(appId) > 4_294_967_295)) throw new ReleaseError(400, "숫자 Steam AppID를 확인하세요.");
  const region = text(scope.regions, "배포 지역", 128, true).toUpperCase().replace(/\s/g, "");
  if (region && region !== "GLOBAL" && !/^[A-Z]{2}(?:,[A-Z]{2})*$/.test(region)) {
    throw new ReleaseError(400, "지역은 GLOBAL 또는 KR,DE처럼 국가 코드로 입력하세요.");
  }
  const { account, preGenerated, liveGenerated } = scope;
  if ((account !== "unknown" && account !== "initial" && account !== "other")
    || (preGenerated !== "unknown" && preGenerated !== "yes" && preGenerated !== "no")
    || (liveGenerated !== "unknown" && liveGenerated !== "yes" && liveGenerated !== "no")) {
    throw new ReleaseError(400, "초기 타이틀 적용 및 AI 사용 여부를 확인하세요.");
  }
  const date = (key: string) => {
    const value = text(scope[key], "한국 시간", 16, true);
    if (value && kstInstant(value) === null) throw new ReleaseError(400, "유효한 한국 시간 날짜·시각을 입력하세요.");
    return value;
  };
  return { appId, regions: [...new Set(region.split(","))].sort().join(","), account, preGenerated, liveGenerated,
    feePaidAt: date("feePaidAt"), comingSoonAt: date("comingSoonAt"), plannedAt: date("plannedAt") };
}

async function json(req: IncomingMessage, limit = 24_576) {
  const chunks: Buffer[] = [];
  let size = 0;
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      else { chunks.length = 0; reject(new ReleaseError(413, "출시 기록 요청이 너무 큽니다.")); }
    });
    req.on("end", () => {
      if (size > limit) return;
      try { resolve(record(JSON.parse(Buffer.concat(chunks).toString("utf8")))); }
      catch { reject(new ReleaseError(400, "출시 기록 JSON을 확인하세요.")); }
    });
    req.on("error", reject);
    req.on("aborted", () => reject(new ReleaseError(400, "출시 기록 요청이 중단됐습니다.")));
  });
}

function candidatesDirectory(project: string, write = false, directory = "steam-release") {
  const folder = path.join(project, directory);
  if (write) fs.mkdirSync(folder, { recursive: true });
  if (fs.existsSync(folder) && path.relative(folder, fs.realpathSync(folder))) throw new ReleaseError(400, "출시 후보 저장 폴더를 확인하세요.");
  return folder;
}
function releaseRequest(req: IncomingMessage, projects: string) {
  const url = new URL(req.url ?? "/", "http://local");
  if (url.pathname !== "/" || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")
    || !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? "")
    || req.headers.forwarded || req.headers["x-forwarded-for"]) {
    throw new ReleaseError(403, "출시 보좌는 이 PC의 Vision Engine에서 사용할 수 있습니다.");
  }
  const project = url.searchParams.get("project") ?? "";
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(project)) throw new ReleaseError(404, "출시 작업 프로젝트를 확인하세요.");
  const location = path.join(fs.realpathSync(projects), project);
  if (!fs.existsSync(path.join(location, "project.json")) || path.relative(location, fs.realpathSync(location))) {
    throw new ReleaseError(404, "출시 작업 프로젝트를 확인하세요.");
  }
  return { url, project, location };
}

function readMobileCandidate(folder: string, id: unknown): MobileCandidate | null {
  if (!validId(id)) throw new ReleaseError(400, "모바일 출시 후보를 확인하세요.");
  const file = path.join(folder, id + ".json");
  if (!fs.existsSync(file)) return null;
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > 3 * 1024 * 1024) throw new ReleaseError(400, "모바일 후보 파일을 확인하세요.");
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as MobileCandidate;
  if (data.schema !== 1 || data.id !== id || !Number.isSafeInteger(data.revision) || (data.store !== "play" && data.store !== "ios")
    || (data.mode !== "team" && data.mode !== "test") || !data.scope || !Array.isArray(data.reviews) || !Array.isArray(data.milestones)) {
    throw new ReleaseError(400, "모바일 후보 기록이 일치하지 않습니다.");
  }
  return data;
}
function readCandidate(project: string, id: string): SteamCandidate | null {
  if (!validId(id)) throw new ReleaseError(400, "출시 후보 ID를 확인하세요.");
  const target = path.join(candidatesDirectory(project), id + ".json");
  if (!fs.existsSync(target)) return null;
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024) throw new ReleaseError(400, "출시 후보 파일 경로와 크기를 확인하세요.");
  const candidate = JSON.parse(fs.readFileSync(target, "utf8")) as SteamCandidate;
  if (candidate.schema !== 1 || candidate.id !== id || candidate.build?.jobId !== id
    || !Number.isSafeInteger(candidate.revision) || !Array.isArray(candidate.decisions) || !Array.isArray(candidate.approvals)
    || !designRecordsValid(candidate.designReviews)) {
    throw new ReleaseError(400, "출시 후보 기록이 일치하지 않습니다.");
  }
  return candidate;
}
function saveReleaseFile(target: string, next: unknown) {
  const staging = target + "." + crypto.randomUUID() + ".tmp";
  try {
    const fd = fs.openSync(staging, "wx");
    try { fs.writeFileSync(fd, JSON.stringify(next)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(staging, target);
  } finally { fs.rmSync(staging, { force: true }); }
}
function readOperations(target: string, candidate: SteamCandidate): SteamOperations | null {
  if (!fs.existsSync(target)) return null;
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > STEAM_SALES_REPORT_MAX_BYTES) {
    throw new ReleaseError(400, "판매·정산 기록 파일을 확인하세요.");
  }
  const value = JSON.parse(fs.readFileSync(target, "utf8")) as SteamOperations;
  const pub = value.publication;
  if (value.schema !== 1 || pub?.buildGuid !== candidate.build.buildGuid || pub?.zipSha256 !== candidate.build.bundle.sha256
    || (pub?.mode !== "test" && pub?.mode !== "store") || !Array.isArray(value.sales) || !Array.isArray(value.statements)
    || !candidate.approvals.some(a => a.revision === pub.approvalRevision && a.checklistKey === pub.checklistKey)) {
    throw new ReleaseError(409, "판매·정산 기록과 출시 승인 이력이 일치하지 않습니다.");
  }
  return value;
}
function readSupport(target: string, initial: SteamSupportLog): SteamSupportLog {
  if (!fs.existsSync(target)) return initial;
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) throw new ReleaseError(400, "지원·패치 기록 파일을 확인하세요.");
  const log = JSON.parse(fs.readFileSync(target, "utf8")) as SteamSupportLog;
  if (log.schema !== 1 || log.appId !== initial.appId || log.mode !== initial.mode || !Array.isArray(log.issues)
    || log.baseline?.candidateId !== initial.baseline.candidateId || log.baseline.buildGuid !== initial.baseline.buildGuid
    || log.baseline.zipSha256 !== initial.baseline.zipSha256 || log.issues.some(issue => !Array.isArray(issue?.checks))) {
    throw new ReleaseError(409, "지원·패치 기록과 공개 빌드가 일치하지 않습니다.");
  }
  return log;
}
const matching = (a: WindowsBuildReceipt, b: WindowsBuildReceipt) =>
  a.jobId === b.jobId && a.buildGuid === b.buildGuid && a.bundle.sha256 === b.bundle.sha256;

function releaseMarkdown(candidate: SteamCandidateView) {
  const escape = (value: string) => value.replace(/[<>&\[\]`*_\\]/g, "\\$&").replace(/\r?\n/g, " ");
  const at = (date: number) => new Date(date + 9 * 3_600_000).toISOString().slice(0, 16).replace("T", " ") + " KST";
  const state = { pending: "확인 대기", blocked: "보류", review: "재검토", pass: "팀 확인", na: "범위 제외" };
  const scope = candidate.scope;
  const rows = [
    "# Steam 출시 검토",
    "",
    "- 대상 · Windows",
    "- Steam AppID · " + (scope.appId || "미등록"),
    "- 배포 지역 · " + (scope.regions || "미정"),
    "- 공개 예정 · " + (scope.plannedAt ? scope.plannedAt.replace("T", " ") + " KST" : "미정"),
    "- 빌드 GUID · " + candidate.build.buildGuid,
    "- ZIP SHA-256 · " + candidate.build.bundle.sha256,
    "- 마지막 ZIP 대조 · " + at(candidate.verifiedAt),
    "- 후보 개정 · " + candidate.revision,
    "- 내부 승인 · " + (candidate.localApprovalCurrent ? "현재 개정에서 기록됨" : "현재 개정 확인 필요"),
    "",
    "## 플레이테스트",
    "",
    ...(candidate.outsidePlaytestStatus ? [candidate.outsidePlaytestStatus, ""] : []),
    ...(candidate.playtests.length ? candidate.playtests.map(item => `- ${item.capture === "automated" ? "자동 검증" : "직접 플레이"} · ${item.sessionId}`)
      : ["- 연결한 기록 없음"]),
  ];
  rows.push("", "## 수록 에셋과 권리", "",
    candidate.assets.sourceSha256 ? "수록 목록 SHA-256 · " + candidate.assets.sourceSha256 : "이 빌드의 수록 목록을 확인할 수 없습니다.");
  if (candidate.assets.sourceSha256) rows.push("", STEAM_INVENTORY_SCOPE);
  if (candidate.assets.state === "unreadable") rows.push("", "에셋 대장을 읽지 못했습니다.");
  if (candidate.assets.state === "available") rows.push("", buildOriginSummary(candidate.assets.rows));
  if (candidate.assets.state === "available" && candidate.assets.rows.length) rows.push("", packedSummary(candidate.assets.rows), "", packedHint);
  const evidenceNote = preGeneratedEvidenceNote(candidate.scope.preGenerated, candidate.assets);
  if (evidenceNote) rows.push("", evidenceNote);
  const restrictions = candidate.assets.rows.flatMap(asset => {
    const sources = restrictedAssetSources(asset);
    return sources.length ? ["- " + escape(asset.path) + " — " + sources.map(escape).join(" / ")] : [];
  });
  const unconfirmed = candidate.assets.rows.flatMap(asset => {
    const sources = unconfirmedLicenseSources(asset);
    return sources.length ? ["- " + escape(asset.path) + " — " + sources.map(escape).join(" / ")] : [];
  });
  if (unconfirmed.length) rows.push("", "### 사용권 상태 미확인 수록 파일 (" + unconfirmed.length + ")", "", ...unconfirmed);
  const missing = candidate.assets.rows.flatMap(asset => {
    const sources = missingLicenseNotes(asset);
    return sources.length ? ["- " + escape(asset.path) + " — " + sources.map(escape).join(" / ")] : [];
  });
  if (missing.length) rows.push("", "### 사용권 근거 미입력 수록 파일 (" + missing.length + ")", "", ...missing);
  if (restrictions.length) rows.push("", "### 사용 제한이 기록된 수록 파일 (" + restrictions.length + ")", "", ...restrictions);
  if (missing.length || restrictions.length || unconfirmed.length) rows.push("", "### 전체 수록 목록");
  for (const asset of candidate.assets.rows) {
    rows.push("", "- " + escape(asset.path) + " · " + STEAM_ASSET_STATES[asset.status], "  - 원본 파일 SHA-256 · " + asset.sha256);
    if (asset.matches) {
      rows.push("  - " + duplicateAssetHelp);
      for (const match of asset.matches) rows.push("  - 대장 후보 · " + escape(match.title) + " · " + match.id
        + " · 시안 " + match.version + " · " + escape(match.name) + " · " + match.imageId);
    }
    if (asset.ledger?.mesh?.reviewIssue) rows.push("  - 메시 검토 · " + escape(asset.ledger.mesh.reviewIssue));
    if (asset.ledger?.mesh) rows.push("  - 연결된 OBJ · " + escape(asset.ledger.mesh.name) + " · " + STEAM_ASSET_ORIGINS[asset.ledger.mesh.origin] + " · " + STEAM_ASSET_LICENSES[asset.ledger.mesh.license] + " · " + escape(asset.ledger.mesh.notes || "근거 미입력") + " · 기준 시안의 제작 이력");
    if (asset.ledger) rows.push("  - 대장 · " + escape(asset.ledger.title) + " · " + asset.ledger.id);
    const replacement = asset.ledger?.replacementImage;
    if (replacement) rows.push("  - 현재 대장 승인 시안 " + replacement.version + " · " + escape(replacement.name),
      "    - 승인 시안 SHA-256 · " + replacement.sha256);
    if (replacement === null) rows.push("  - 현재 대장에 승인된 시안이 없습니다.");
    for (const version of asset.ledger?.lineage ?? []) {
      const maker = version.artist ? " · 리터치 " + escape(version.artist) : "";
      rows.push("  - " + escape(version.name) + " · " + STEAM_ASSET_ORIGINS[version.origin] + maker + " · " + STEAM_ASSET_LICENSES[version.license],
        "    - 버전 SHA-256 · " + version.sha256);
      rows.push("    - 권리 근거 · " + escape(version.licenseNotes?.trim() || "미입력"));
    }
  }
  rows.push("", "## 출시 항목");
  for (const check of candidate.checks) {
    rows.push("", `### ${check.label} · ${state[check.state]}`, "", check.guidance);
    if (check.hint) rows.push("", check.hint);
    if (check.decision) rows.push("", `담당자 기록 · ${escape(check.decision.reviewer)} · ${at(check.decision.at)}`, escape(check.decision.reference));
    if (check.source) rows.push("", "[" + check.source.label + "](" + check.source.url + ") · 확인 " + check.source.checkedOn);
  }
  if (candidate.approvals.length) {
    rows.push("", "## 내부 승인 이력");
    for (const approval of candidate.approvals) rows.push("", `- 개정 ${approval.revision} · ${escape(approval.reviewer)} · ${at(approval.at)} · ${escape(approval.note)}`);
  }
  if (candidate.design.state !== "legacy") rows.push("", "## 검토한 기획·전투 밸런스", "", STEAM_DESIGN_LABELS[candidate.design.state]);
  for (const review of candidate.designReviews ?? []) {
    rows.push("", `- ${review.mode === "test" ? "기능 시험" : "팀 확인"} · ${escape(review.reviewer)} · ${at(review.at)}`,
      `  - GDD SHA-256 · ${review.gddSha256}`, `  - 밸런스 SHA-256 · ${review.balanceSha256}`,
      `  - 수록 GUID · ${review.packedGuid} · 수록 목록 SHA-256 · ${review.inventorySha256}`, `  - ${escape(review.note)}`);
  }
  return rows.join("\n") + "\n";
}

export function steamReleaseApiPlugin(dataRoot: string, projects: string): Plugin {
  return { name: "vision-engine-steam-release", configureServer(server) {
    server.middlewares.use("/api/mobile-release", (req, res) => {
      const respond = (status: number, value: unknown) => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify(value));
      };
      void (async () => {
        const { url, project, location } = releaseRequest(req, projects);
        const folder = candidatesDirectory(location, false, "mobile-release");
        if (req.method === "GET") {
          const download = url.searchParams.get("download");
          if (download !== null) {
            const item = readMobileCandidate(folder, download);
            if (!item) throw new ReleaseError(404, "모바일 후보 기록을 찾을 수 없습니다.");
            res.setHeader("Content-Type", "text/markdown; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("Content-Disposition", `attachment; filename="mobile-review-${item.id}.md"`);
            return res.end(mobileReleaseMarkdown(mobileCandidateView(item)));
          }
          const candidates = (fs.existsSync(folder) ? fs.readdirSync(folder) : []).filter(name => name.endsWith(".json") && validId(name.slice(0, -5)))
            .map(name => readMobileCandidate(folder, name.slice(0, -5))).filter((item): item is MobileCandidate => Boolean(item))
            .sort((a, b) => b.createdAt - a.createdAt).map(item => mobileCandidateView(item));
          return respond(200, { ok: true, candidates });
        }
        if (req.method !== "POST") throw new ReleaseError(405, "GET·POST만 지원합니다.");
        if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? "")) throw new ReleaseError(415, "JSON 요청을 확인하세요.");
        if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new ReleaseError(403, "현재 앱에서 출시 보좌를 여세요.");
        const input = await json(req);
        const lease = acquireWorkspaceLease(location, { action: "mobile-release", project });
        try {
          const now = Date.now();
          if (input.action === "create") {
            const directory = candidatesDirectory(location, true, "mobile-release");
            if (fs.readdirSync(directory).filter(name => name.endsWith(".json") && validId(name.slice(0, -5))).length >= 200) {
              throw new ReleaseError(409, "모바일 후보가 저장 한도에 도달했습니다.");
            }
            const item = createMobileCandidate(input, crypto.randomUUID(), now);
            saveReleaseFile(path.join(directory, item.id + ".json"), item);
            return respond(201, { ok: true, candidate: mobileCandidateView(item) });
          }
          const current = readMobileCandidate(folder, input.id);
          if (!current) throw new ReleaseError(404, "모바일 후보 기록을 찾을 수 없습니다.");
          const next = updateMobileCandidate(current, input, now);
          if (next !== current) saveReleaseFile(path.join(folder, next.id + ".json"), next);
          return respond(200, { ok: true, candidate: mobileCandidateView(next) });
        } finally { lease.release(); }
      })().catch((error: unknown) => {
        const specific = error instanceof ReleaseError || error instanceof MobileReleaseError;
        respond(specific ? error.status : 500, { ok: false, error: specific ? error.message : "모바일 후보를 읽거나 저장하지 못했습니다." });
      });
    });
    server.middlewares.use("/api/steam-release", (req, res) => {
      const respond = (status: number, value: unknown) => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify(value));
      };
      void (async () => {
        const { url, project, location } = releaseRequest(req, projects);
        const builds = listWindowsBuildReceipts(dataRoot, project);
        const designFolder = candidatesDirectory(location);
        let inputs: ReturnType<typeof readCurrentDesign> | undefined;
        const tests = listPlaytestSummaries(location).sessions;
        let assets: ReturnType<typeof listAssets> | undefined;
        const findReceipt = (candidate: SteamCandidate) => builds.find(build => matching(build, candidate.build));
        const view = (candidate: SteamCandidate, receipt: WindowsBuildReceipt | undefined = findReceipt(candidate), linked = Boolean(receipt)) => {
          const playtests: SteamPlaytest[] = tests.filter(result => result.buildGuid === candidate.build.buildGuid)
            .filter(result => !result.cohortTest).map(({ sessionId, capture, durationMs, truncated }) => ({ sessionId, capture, durationMs, truncated }));
          const inventory = linked ? receipt?.inventory : undefined;
          const design = designView(candidate, designFolder, linked ? receipt : undefined, designRequired(candidate) ? inputs ??= readCurrentDesign(location) : undefined);
          return { ...steamCandidateView(candidate, playtests, linked, STEAM_RULES, reconcileSteamAssets(inventory, () => assets ??= listAssets(project)), design),
            outsidePlaytestStatus: outsidePlaytestStatus(location, candidate.build.buildGuid) };
        };
        const verifiedReceipt = async (candidate: SteamCandidate) => {
          const receipt = findReceipt(candidate);
          if (receipt) {
            try { await verifyWindowsBuildReceipt(dataRoot, receipt); }
            catch { return undefined; }
          }
          return receipt;
        };
        const verifiedView = async (candidate: SteamCandidate) => {
          const receipt = await verifiedReceipt(candidate);
          return view(candidate, receipt ?? findReceipt(candidate), Boolean(receipt));
        };
        const checkedView = (candidate: SteamCandidate) => candidate.approvals.length ? verifiedView(candidate) : view(candidate);
        const designId = url.searchParams.get("design");
        if (designId !== null) {
          if (req.method !== "GET") throw new ReleaseError(405, "검토 원본은 읽기만 지원합니다.");
          if (!validId(designId)) throw new ReleaseError(404, "출시 후보를 찾을 수 없습니다.");
          const candidate = readCandidate(location, designId);
          const document = url.searchParams.get("document");
          if (!candidate || (document !== "gdd" && document !== "balance") || !designRequired(candidate)) throw new ReleaseError(404, "검토 원본을 찾을 수 없습니다.");
          let expected: string;
          let source: Buffer;
          if (url.searchParams.get("source") === "current") {
            const original = readCurrentDesign(location)?.[document];
            if (!original || url.searchParams.get("sha256") !== original.sha256) {
              throw new ReleaseError(409, "설계 원본이 바뀌었습니다. 출시 후보를 다시 열어 주세요.");
            }
            expected = original.sha256;
            source = original.bytes;
          } else {
            const review = candidate.designReviews?.find(item => item.id === url.searchParams.get("review"));
            if (!review) throw new ReleaseError(404, "검토 이력을 찾을 수 없습니다.");
            expected = document === "gdd" ? review.gddSha256 : review.balanceSha256;
            try { source = readDesignSnapshot(designFolder, document, expected); }
            catch { throw new ReleaseError(422, "보관된 검토 원본의 지문을 확인하지 못했습니다."); }
          }
          const name = document === "gdd" ? `GDD-${expected.slice(0, 8)}.md` : `BattleBalance-${expected.slice(0, 8)}.json`;
          res.setHeader("Content-Type", document === "gdd" ? "text/markdown; charset=utf-8" : "application/json; charset=utf-8");
          res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
          res.setHeader("Cache-Control", "no-store");
          return res.end(source);
        }
        const operationsId = url.searchParams.get("operations");
        if (operationsId !== null) {
          if (!validId(operationsId)) throw new ReleaseError(400, "판매 기록을 연결할 출시 후보를 확인하세요.");
          const candidate = readCandidate(location, operationsId);
          if (!candidate) throw new ReleaseError(404, "출시 후보 기록을 찾을 수 없습니다.");
          const file = path.join(candidatesDirectory(location), operationsId + ".operations.json");
          if (url.searchParams.get("support") === "1") {
            const target = path.join(candidatesDirectory(location), operationsId + ".support.json");
            if (req.method === "GET") {
              const pub = readOperations(file, candidate)?.publication;
              const support = pub ? readSupport(target, initialSteamSupport(pub, candidate.id)) : null;
              if (url.searchParams.get("download") === "1") {
                if (!support) throw new ReleaseError(404, "공개 확인 기록을 먼저 연결하세요.");
                res.setHeader("Content-Type", "text/markdown; charset=utf-8");
                res.setHeader("Content-Disposition", `attachment; filename="steam-support-${candidate.id}.md"`);
                res.setHeader("Cache-Control", "no-store");
                return res.end(steamSupportMarkdown(support));
              }
              return respond(200, { ok: true, support, writable: Boolean(pub && pub.appId === candidate.scope.appId && findReceipt(candidate)) });
            }
            if (req.method !== "POST") throw new ReleaseError(405, "GET·POST만 지원합니다.");
            if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? "")) throw new ReleaseError(415, "JSON 요청을 확인하세요.");
            const input = await json(req);
            const lease = acquireWorkspaceLease(location, { action: "steam-support", project });
            try {
              const current = readCandidate(location, operationsId);
              const pub = current && readOperations(file, current)?.publication;
              const baseline = current && pub?.appId === current.scope.appId ? await verifiedView(current) : null;
              if (!pub || !baseline?.buildLinked) {
                throw new ReleaseError(409, "공개 기록과 원래 프로젝트의 Windows ZIP을 먼저 확인하세요.");
              }
              const support = readSupport(target, initialSteamSupport(pub, operationsId));
              const next = await updateSteamSupport(support, input, {
                build: async id => {
                  if (id === baseline.id) return baseline;
                  const linked = validId(id) ? readCandidate(location, id) : null;
                  return linked ? verifiedView(linked) : null;
                }, session: id => playtestEvidence(location, id),
              }, Date.now());
              saveReleaseFile(target, next);
              return respond(200, { ok: true, support: next, writable: true });
            } finally { lease.release(); }
          }
          if (req.method === "GET") {
            const operations = readOperations(file, candidate);
            const writable = Boolean(operations && operations.publication.appId === candidate.scope.appId && await verifiedReceipt(candidate));
            if (url.searchParams.get("download") === "1") {
              if (!operations) throw new ReleaseError(404, "공개 확인 기록을 먼저 저장하세요.");
              res.setHeader("Content-Type", "text/markdown; charset=utf-8");
              res.setHeader("Content-Disposition", `attachment; filename="steam-operations-${operationsId}.md"`);
              res.setHeader("Cache-Control", "no-store");
              return res.end(steamOperationsMarkdown(operations, writable));
            }
            return respond(200, { ok: true, operations, writable });
          }
          if (req.method !== "POST") throw new ReleaseError(405, "GET·POST만 지원합니다.");
          if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? "")) throw new ReleaseError(415, "JSON 요청을 확인하세요.");
          const input = await json(req, 2 * STEAM_SALES_REPORT_MAX_BYTES + 8192);
          const lease = acquireWorkspaceLease(location, { action: "steam-operations", project });
          const result = await (async () => {
            try {
              const latest = readCandidate(location, operationsId);
              const receipt = latest && await verifiedReceipt(latest);
              if (!latest || !receipt) throw new ReleaseError(409, "원래 프로젝트에서 검증된 Windows ZIP을 연결하세요.");
              const operations = readOperations(file, latest);
              const now = Date.now();
              let next: SteamOperations;
              if (input.action === "publication-record") {
                if (operations) throw new ReleaseError(409, "이 후보에 이미 공개 확인 기록이 있습니다.");
                if (input.revision !== latest.revision) throw new ReleaseError(409, "최신 출시 후보 개정을 다시 열어 주세요.");
                next = { schema: 1, publication: checkSteamPublication(input, view(latest, receipt), now), sales: [], statements: [] };
              } else {
                if (!operations || operations.publication.appId !== latest.scope.appId) {
                  throw new ReleaseError(409, "해당 AppID의 공개 확인 기록을 먼저 연결하세요.");
                }
                if (input.action === "sales-preview") {
                  const preview = previewSteamSales(input.report, operations.publication, input.date, now, operations.sales);
                  return { ok: true, preview };
                }
                next = recordSteamOperations(input, operations, now);
              }
              if (next !== operations) saveReleaseFile(file, next);
              return { ok: true, operations: next, writable: true };
            } finally { lease.release(); }
          })();
          return respond(200, result);
        }
        if (req.method === "GET") {
          const download = url.searchParams.get("download");
          if (download !== null) {
            const candidate = readCandidate(location, download);
            if (!candidate) throw new ReleaseError(404, "출시 후보 기록을 찾을 수 없습니다.");
            const markdown = releaseMarkdown(await checkedView(candidate));
            res.setHeader("Content-Type", "text/markdown; charset=utf-8");
            res.setHeader("Content-Disposition", `attachment; filename="steam-review-${candidate.id}.md"`);
            res.setHeader("Cache-Control", "no-store");
            return res.end(markdown);
          }
          const folder = candidatesDirectory(location);
          const candidates = (fs.existsSync(folder) ? fs.readdirSync(folder) : [])
            .filter(name => name.endsWith(".json") && validId(name.slice(0, -5)))
            .map(name => readCandidate(location, name.slice(0, -5))).filter((candidate): candidate is SteamCandidate => Boolean(candidate))
            .sort((a, b) => b.createdAt - a.createdAt);
          return respond(200, { ok: true, builds, candidates: await Promise.all(candidates.map(checkedView)) });
        }
        if (req.method !== "POST") throw new ReleaseError(405, "GET·POST만 지원합니다.");
        if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? "")) throw new ReleaseError(415, "JSON 요청을 확인하세요.");
        const input = await json(req);
        const id = input.id;
        if (!validId(id)) throw new ReleaseError(400, "출시 후보 ID를 확인하세요.");
        const existing = readCandidate(location, id);
        const build = builds.find(receipt => receipt.jobId === id);
        if (input.action === "create" && existing) return respond(200, { ok: true, candidate: view(existing) });
        if (input.action === "create" || input.action === "approve" || input.action === "design-review") {
          if (!build || (existing && !matching(build, existing.build))) throw new ReleaseError(409, "이 프로젝트에 검증할 Windows 빌드 ZIP이 없습니다.");
          try { await verifyWindowsBuildReceipt(dataRoot, build); }
          catch { throw new ReleaseError(409, "빌드 ZIP을 읽거나 저장된 해시와 대조할 수 없습니다."); }
        }
        const lease = acquireWorkspaceLease(location, { action: "steam-release", project });
        try {
          const current = readCandidate(location, id);
          const now = Date.now();
          let next: SteamCandidate;
          if (input.action === "create") {
            if (current) return respond(200, { ok: true, candidate: view(current) });
            next = { schema: 1, id, revision: 0, createdAt: now, verifiedAt: now, build: build!,
              scope: INITIAL_STEAM_SCOPE, decisions: [], approvals: [] };
          } else {
            if (!current) throw new ReleaseError(404, "출시 후보 기록을 찾을 수 없습니다.");
            if (input.action === "scope" && input.revision !== current.revision) {
              return respond(409, { ok: false, scopeConflict: { scope: current.scope, revision: current.revision },
                error: "팀원이 후보를 변경했습니다. 최신 값과 편집한 값을 확인하세요." });
            }
            if (input.revision !== current.revision) throw new ReleaseError(409, "다른 변경이 저장됐습니다. 최신 출시 후보를 다시 열어 주세요.");
            next = { ...current, revision: current.revision + 1 };
            if (input.action === "scope") {
              next.scope = normalizeScope(input.scope);
              if ((Object.keys(next.scope) as (keyof SteamScope)[]).every(key => next.scope[key] === current.scope[key])) {
                return respond(200, { ok: true, candidate: view(current) });
              }
            } else if (input.action === "review") {
              const rule = STEAM_RULES.find(item => item.id === input.rule);
              if (!rule || !STEAM_RULE_IDS.includes(rule.id)) throw new ReleaseError(400, "검토 항목을 확인하세요.");
              const verdict = input.verdict;
              if (verdict !== "pass" && verdict !== "hold") throw new ReleaseError(400, "팀 확인 또는 보류를 선택하세요.");
              const model = view(current);
              const check = model.checks.find(item => item.id === rule.id);
              if (check?.assetReviewKey && input.assetReviewKey !== check.assetReviewKey) {
                return respond(409, { ok: false, refreshAssets: true, error: "화면에서 본 에셋 근거와 현재 대장이 일치하는지 확인할 수 없습니다. 최신 수록 에셋을 확인한 뒤 다시 기록하세요." });
              }
              if (check?.state === "na") throw new ReleaseError(409, "이 후보에 적용되지 않는 항목입니다.");
              if (verdict === "pass" && check?.state === "blocked" && check.hint) throw new ReleaseError(409, check.hint);
              let playtestId;
              if (rule.id === "qa" && verdict === "pass") {
                const proof = model.playtests.find(item => item.sessionId === input.playtestId && item.capture === "player" && !item.truncated);
                if (!proof) throw new ReleaseError(409, "이 빌드에서 직접 플레이한 기록을 선택하세요.");
                playtestId = proof.sessionId;
              }
              next.decisions = [...current.decisions, { rule: rule.id as SteamRuleId, scopeKey: reviewKey(rule, current, model.assets), verdict,
                reviewer: text(input.reviewer, "검토자", 64), reference: text(input.reference, "확인 근거", 1200), playtestId, at: now }];
            } else if (input.action === "design-review") {
              const mode = input.mode;
              if (mode !== "team" && mode !== "test") throw new ReleaseError(400, "팀 확인 또는 기능 시험을 선택하세요.");
              const latest = readCurrentDesign(location);
              if (!latest || input.gddSha256 !== latest.gdd.sha256 || input.balanceSha256 !== latest.balance.sha256) {
                throw new ReleaseError(409, "검토한 기획서나 밸런스가 바뀌었습니다. 후보를 새로고침하고 다시 확인하세요.");
              }
              if (!build || !designView(current, designFolder, build, latest).canReview) throw new ReleaseError(409, "현재 전투 밸런스 파일을 실제 빌드 수록 목록과 대조하세요.");
              if ((current.designReviews?.length ?? 0) >= 12) throw new ReleaseError(409, "이 빌드의 설계 검토 보관 한도에 도달했습니다.");
              const reviewer = text(input.reviewer, "검토자", 64);
              const note = text(input.note, "설계 검토 근거", 1200);
              try { next.designReviews = [...(current.designReviews ?? []), saveDesignReview(designFolder, build, latest, { mode, reviewer, note, at: now })]; }
              catch { throw new ReleaseError(422, "검토 원본을 보관하지 못했습니다. 기존 원본과 저장 상태를 확인하세요."); }
              next.verifiedAt = now;
              inputs = latest;
            } else if (input.action === "approve") {
              const model = view(current);
              if (!model.readyForApproval) throw new ReleaseError(409, "남은 출시 검토를 먼저 확인하세요.");
              next.verifiedAt = now;
              next.approvals = [...current.approvals, { reviewer: text(input.reviewer, "승인 담당자", 64),
                note: text(input.note, "승인 근거", 1200), at: now, revision: next.revision, checklistKey: checklistKey(model.checks) }];
            } else throw new ReleaseError(400, "지원하는 출시 기록 요청을 확인하세요.");
          }
          saveReleaseFile(path.join(candidatesDirectory(location, true), next.id + ".json"), next);
          return respond(200, { ok: true, candidate: view(next) });
        } finally { lease.release(); }
      })().catch((error: unknown) => {
        const specific = error instanceof ReleaseError || error instanceof SteamOperationsError;
        respond(specific ? error.status : 500, { ok: false, error: specific ? error.message : "Steam 출시 기록을 읽거나 저장하지 못했습니다." });
      });
    });
  }};
}
