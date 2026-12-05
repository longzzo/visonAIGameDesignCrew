import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";
import type { GameSkill, GameSkillEvidence, GameSkillProof, GameSkillRow } from "../shared/game-skills.ts";
import { CUE_TIMING_MAX_BYTES } from "../shared/cue-timing.ts";
import { listAssets } from "./asset-store.mjs";
import { listWindowsBuildReceipts, verifyWindowsBuildReceipt } from "./build-worker-api.ts";
import { CueTimingFormatError, cueTimingMarkdown, readCueTiming } from "./cue-timing.ts";
import { GAME_SKILLS } from "./game-skill-catalog.ts";
import { acquireWorkspaceLease } from "./workspace-lease.mjs";

const versionKey = (skill: GameSkill) => createHash("sha256").update(JSON.stringify(skill)).digest("hex");
const hexHash = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const maxProofs = 200;

class SkillError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function proofFile(projectDirectory: string, create = false) {
  const directory = path.join(projectDirectory, "game-skills");
  if (create) fs.mkdirSync(directory, { recursive: true });
  if (fs.existsSync(directory) && path.relative(directory, fs.realpathSync(directory))) {
    throw new SkillError(422, "스킬 증거 저장 폴더를 확인하세요.");
  }
  return path.join(directory, "evidence.json");
}

function readProofs(projectDirectory: string): GameSkillProof[] {
  const file = proofFile(projectDirectory);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return [];
  const invalid = () => new SkillError(422, "스킬 증거 기록의 형식이 일치하지 않습니다.");
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) throw invalid();
  let data: { schema: number; proofs: GameSkillProof[] };
  try { data = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { throw invalid(); }
  if (data?.schema !== 1 || !Array.isArray(data.proofs) || data.proofs.length > maxProofs) throw invalid();
  for (const proof of data.proofs) {
    const source = proof?.source;
    if (!source || typeof proof.skillId !== "string" || !/^[a-z0-9-]{1,60}$/.test(proof.skillId)
      || !hexHash.test(proof.versionKey) || !Number.isSafeInteger(proof.at) || proof.at <= 0
      || (source.kind !== "frames" && source.kind !== "windows") || typeof source.label !== "string" || source.label.length > 400
      || !(source.kind === "frames" ? hexHash : uuid).test(source.reference)
      || source.id !== `${source.kind}-${source.reference}`
      || (source.kind === "frames" && !/^asset-[a-f0-9-]{36}$/.test(source.assetId ?? ""))
      || !Array.isArray(source.fingerprints) || source.fingerprints.length < 1 || source.fingerprints.length > 8
      || source.fingerprints.some(entry => !entry || typeof entry.label !== "string" || entry.label.length > 60
        || typeof entry.value !== "string" || !/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/.test(entry.value))) throw invalid();
  }
  return data.proofs;
}

function writeAtomic(file: string, contents: string | Buffer) {
  const stage = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(stage, contents, { flag: "wx" });
    fs.renameSync(stage, file);
  } finally { fs.rmSync(stage, { force: true }); }
}

function projectSources(dataRoot: string, project: string) {
  const receipts = listWindowsBuildReceipts(dataRoot, project);
  const windows: GameSkillEvidence[] = receipts.map(receipt => ({ id: `windows-${receipt.jobId}`, kind: "windows", reference: receipt.jobId,
    label: `빌드 ${receipt.buildGuid.slice(0, 12)}`, fingerprints: [
      { label: "빌드 GUID", value: receipt.buildGuid }, { label: "Windows ZIP SHA-256", value: receipt.bundle.sha256 },
    ], href: "/api/build-workers?" + new URLSearchParams({ project, download: receipt.jobId }) }));
  const frames: GameSkillEvidence[] = listAssets(project).flatMap(asset => (asset.buildEvidence ?? []).map(item => ({
    id: `frames-${item.id}`, kind: "frames", reference: item.id, assetId: asset.id,
    frameContext: `시험 기준 대장 r${item.report.sourceRevision} · 현재 대장 r${asset.revision} · ` +
      (!asset.approval ? "현재 승인 시안 없음" : asset.approval.candidateId === item.candidateIds.B ? "현재 승인 시안은 리터치 B" :
        asset.approval.candidateId === item.candidateIds.A ? "현재 승인 시안은 기준 A" : "현재 승인 시안은 이 A/B 시험에 포함되지 않음"),
    label: [asset.spec.title, item.sceneLabel, `A ${item.report.builds.A.BuildGUID.slice(0, 8)} / B ${item.report.builds.B.BuildGUID.slice(0, 8)}`].filter(Boolean).join(" · "),
    fingerprints: [
      { label: "A 빌드 GUID", value: item.report.builds.A.BuildGUID }, { label: "B 빌드 GUID", value: item.report.builds.B.BuildGUID },
      { label: "A 캡처 SHA-256", value: item.report.runs["Run-A"].screenshotSha256 },
      { label: "B 캡처 SHA-256", value: item.report.runs["Run-B"].screenshotSha256 },
      { label: "A 재실행 캡처 SHA-256", value: item.report.runs["Run-Restore-A"].screenshotSha256 },
    ], href: "/api/asset-pipeline?" + new URLSearchParams({ project, id: asset.id, build: item.id, view: "report" }),
  })));
  return { receipts, windows, frames };
}

function matchingSource(a: GameSkillEvidence, b: GameSkillEvidence) {
  return a.id === b.id && a.assetId === b.assetId && JSON.stringify(a.fingerprints) === JSON.stringify(b.fingerprints);
}

function buildRows(projectDirectory: string, sources: ReturnType<typeof projectSources>): GameSkillRow[] {
  const proofs = readProofs(projectDirectory);
  return GAME_SKILLS.map(card => {
    const key = versionKey(card);
    const sourcesAvailable = card.evidenceKind ? sources[card.evidenceKind] : [];
    return { ...card, sourcesAvailable, proofs: proofs.filter(proof => proof.skillId === card.id).reverse().map(proof => {
      const current = sourcesAvailable.find(source => matchingSource(proof.source, source));
      const source = { ...proof.source, label: current?.label ?? proof.source.label, href: current?.href, frameContext: current?.frameContext };
      return { ...proof, source, linked: !!current, currentRecipe: proof.versionKey === key };
    }) };
  });
}

function makeBrief(project: string, row: GameSkillRow) {
  const bullet = (values: string[]) => values.map(value => `- ${value}`);
  const marks = row.proofs.length ? row.proofs.flatMap(proof => [
    `- ${proof.source.reference} · ${new Date(proof.at).toISOString()} · ${proof.linked ? "현재 자료 연결됨" : "이전 자료"} · ${proof.currentRecipe ? "현재 스킬 판본" : "이전 스킬 판본"}`,
    ...(proof.source.frameContext ? [`  - ${proof.source.frameContext}`] : []),
    ...proof.source.fingerprints.map(entry => `  - ${entry.label} \`${entry.value}\``),
  ]) : ["- 연결한 증거 없음. 실제 시험이 남아 있습니다."];
  return [`# ${row.name}`, "", `프로젝트 ID \`${project}\` · 스킬 판본 \`${row.version}\``, `기준 환경 ${row.baseline}`, "",
    "## 담당과 범위", `- 팀 담당 ${row.owner}`, "- Codex가 기획·총괄·최종 검토를 맡고 Claude가 주 구현을 맡습니다.",
    "- 팀 담당자가 아트 리터치와 승인 범위를 확인합니다. 외부 도구 실행과 계정 사용은 팀이 정한 범위에서 진행합니다.",
    `- 현재 상태 ${row.mode === "integrated" ? "앱의 증거 연결 사용 가능" : "설계 단계. 실행 증거가 필요한 상태"}. ${row.availability}`,
    ...(row.requiredTools ? ["", "## 테스트·캡처에 필요한 MCP 도구", ...bullet(row.requiredTools)] : []),
    "", "## 입력", ...bullet(row.inputs), "", "## 납품", ...bullet(row.deliverables),
    "", "## 실제 확인할 항목", ...bullet(row.checks), "- 실행한 명령·도구 버전·결과·실패 조건·증거 경로를 기록합니다.",
    "", "## 출처와 사용권", `- ${row.license}`, ...row.sources.map(source => `- <${source}>`),
    "", "## 앱에 연결한 증거", ...marks, "", "증거는 기록된 파일에만 해당합니다. 실제 플레이와 팀 승인 여부는 별도 확인합니다.", ""].join("\n");
}

async function requestBytes(req: IncomingMessage, limit: number) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw new SkillError(413, "스킬 증거 요청이 너무 큽니다.");
  return Buffer.concat(chunks);
}

async function readSelection(req: IncomingMessage): Promise<{ skillId: string; evidenceId: string }> {
  const bytes = await requestBytes(req, 2_048);
  try {
    const value = JSON.parse(bytes.toString("utf8"));
    if (typeof value?.skillId !== "string" || typeof value.evidenceId !== "string") throw new Error();
    return value;
  } catch { throw new SkillError(400, "스킬과 증거를 선택하세요."); }
}

function readTimingReport(file: string, id: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) throw new SkillError(404, "전투 계측 보고서를 찾을 수 없습니다.");
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > CUE_TIMING_MAX_BYTES) throw new SkillError(422, "저장한 전투 계측 파일을 확인하세요.");
  const bytes = fs.readFileSync(file);
  const summary = readCueTiming(bytes);
  if (summary.id !== id) throw new SkillError(422, "전투 계측 파일 SHA-256이 일치하지 않습니다.");
  return { bytes, summary };
}

export function gameSkillsApiPlugin(dataRoot: string, projects: string): Plugin {
  return { name: "vision-engine-game-skills", configureServer(server) {
    server.middlewares.use("/api/game-skills", (req, res) => { void (async () => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      const reply = (status: number, value: object) => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(value));
      };
      try {
        const { host, origin } = req.headers;
        if (!/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host ?? "") || (origin && origin !== `http://${host}`)
          || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")
          || req.headers.forwarded || req.headers["x-forwarded-for"]) throw new SkillError(403, "이 PC의 Vision Engine에서 게임 스킬을 열어 주세요.");
        const url = new URL(req.url ?? "/", "http://local");
        const project = url.searchParams.get("project") ?? "";
        if (url.pathname !== "/" || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(project)) throw new SkillError(404, "게임 스킬 프로젝트를 확인하세요.");
        const directory = path.join(fs.realpathSync(projects), project);
        if (!fs.lstatSync(path.join(directory, "project.json"), { throwIfNoEntry: false })?.isFile()
          || path.relative(directory, fs.realpathSync(directory))) throw new SkillError(404, "게임 스킬 프로젝트를 찾을 수 없습니다.");
        const timing = url.searchParams.get("timing");
        if (timing !== null) {
          const folder = path.dirname(proofFile(directory));
          if (req.method === "GET" && timing === "list") {
            const list = fs.existsSync(folder) ? fs.readdirSync(folder).flatMap(name => {
              const id = /^cue-timing-([a-f0-9]{64})\.json$/.exec(name)?.[1];
              return id ? [readTimingReport(path.join(folder, name), id).summary] : [];
            }) : [];
            return reply(200, { ok: true, reports: list });
          }
          if (req.method === "GET" && hexHash.test(timing)) {
            const { bytes, summary } = readTimingReport(path.join(folder, `cue-timing-${timing}.json`), timing);
            const original = url.searchParams.get("download") === "json";
            res.setHeader("Content-Disposition", `attachment; filename="cue-timing-${summary.buildGuid}-${timing.slice(0, 8)}.${original ? "json" : "md"}"`);
            res.setHeader("Content-Type", original ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8");
            return res.end(original ? bytes : cueTimingMarkdown(summary));
          }
          if (req.method !== "POST" || timing !== "import") throw new SkillError(400, "전투 계측 요청을 확인하세요.");
          const bytes = await requestBytes(req, CUE_TIMING_MAX_BYTES);
          const summary = readCueTiming(bytes);
          const lease = acquireWorkspaceLease(directory, { action: "game-skill-cue-timing", project });
          try {
            const file = path.join(path.dirname(proofFile(directory, true)), `cue-timing-${summary.id}.json`);
            const duplicate = fs.existsSync(file);
            if (duplicate) readTimingReport(file, summary.id);
            else {
              if (fs.readdirSync(folder).filter(name => /^cue-timing-[a-f0-9]{64}\.json$/.test(name)).length >= 40) throw new SkillError(409, "이 프로젝트의 전투 계측 보관 한도에 도달했습니다.");
              writeAtomic(file, bytes);
            }
            return reply(200, { ok: true, duplicate, report: summary });
          } finally { lease.release(); }
        }
        if (req.method === "GET") {
          const rows = buildRows(directory, projectSources(dataRoot, project));
          const brief = url.searchParams.get("brief");
          if (brief === null) return reply(200, { ok: true, rows });
          const row = rows.find(card => card.id === brief);
          if (!row) throw new SkillError(404, "게임 스킬을 찾을 수 없습니다.");
          res.setHeader("Content-Type", "text/markdown; charset=utf-8");
          res.setHeader("Content-Disposition", `attachment; filename="${row.id}-${row.version}.md"`);
          return res.end(makeBrief(project, row));
        }
        if (req.method !== "POST") throw new SkillError(405, "게임 스킬 요청 방식을 확인하세요.");
        const { skillId, evidenceId } = await readSelection(req);
        const card = GAME_SKILLS.find(entry => entry.id === skillId);
        if (!card?.evidenceKind) throw new SkillError(400, "이 스킬은 프로젝트 증거 연결을 지원하지 않습니다.");
        const sources = projectSources(dataRoot, project);
        const source = sources[card.evidenceKind].find(item => item.id === evidenceId);
        if (!source) throw new SkillError(404, "이 프로젝트에서 선택한 종류의 증거를 찾을 수 없습니다.");
        if (source.kind === "windows") {
          const receipt = sources.receipts.find(item => item.jobId === source.reference);
          if (!receipt) throw new SkillError(404, "Windows 빌드 영수증을 찾을 수 없습니다.");
          try { await verifyWindowsBuildReceipt(dataRoot, receipt); }
          catch { throw new SkillError(422, "Windows ZIP의 크기와 SHA-256을 영수증과 대조하지 못했습니다."); }
        }
        const lease = acquireWorkspaceLease(directory, { action: "game-skill-evidence", project });
        try {
          const refreshed = projectSources(dataRoot, project);
          if (!refreshed[card.evidenceKind].some(item => matchingSource(item, source))) throw new SkillError(409, "증거가 변경됐습니다. 목록을 다시 열어 주세요.");
          const proofs = readProofs(directory);
          const key = versionKey(card);
          const duplicate = proofs.some(proof => proof.skillId === card.id && proof.versionKey === key && matchingSource(proof.source, source));
          if (!duplicate) {
            if (proofs.length >= maxProofs) throw new SkillError(409, "이 프로젝트의 스킬 증거 보관 한도에 도달했습니다.");
            const { href: _href, frameContext: _context, ...snapshot } = source;
            writeAtomic(proofFile(directory, true), JSON.stringify({ schema: 1, proofs: [...proofs, { skillId: card.id, versionKey: key, source: snapshot, at: Date.now() }] }, null, 2) + "\n");
          }
          return reply(200, { ok: true, duplicate, rows: buildRows(directory, refreshed) });
        } finally { lease.release(); }
      } catch (error) {
        if (error instanceof SkillError) return reply(error.status, { ok: false, error: error.message });
        if (error instanceof CueTimingFormatError) return reply(422, { ok: false, error: error.message });
        return reply(409, { ok: false, error: "프로젝트 증거 저장소나 작업 잠금을 확인하세요." });
      }
    })(); });
  } };
}
