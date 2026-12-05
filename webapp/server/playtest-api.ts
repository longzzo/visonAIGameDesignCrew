import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";
import { isPlaytestId, parsePlaytestReport, PLAYTEST_MAX_BYTES, summarizePlaytest, type PlaytestSummary } from "../shared/playtest-report.ts";
import { acquireWorkspaceLease } from "./workspace-lease.mjs";
import { appendPlaytestFeedback, PlaytestFeedbackError, readPlaytestFeedback, renderPlaytestBuildReview, savePlaytestJson } from "./playtest-feedback.ts";
import { loadPlaytestCohort, playtestCohortMarkdown, savePlaytestCohortObservation } from "./playtest-cohort.ts";
import { cohortResults, outsidePlaytestLabel } from "../shared/playtest-cohort.ts";

class PlaytestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function checkDirectory(target: string) {
  const stat = fs.lstatSync(target);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(target, fs.realpathSync(target))) {
    throw new PlaytestError(400, "플레이테스트 저장 폴더를 확인하세요.");
  }
}

function readReport(target: string) {
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > PLAYTEST_MAX_BYTES) {
    throw new PlaytestError(400, "플레이테스트 기록 파일의 경로와 크기를 확인하세요.");
  }
  const report = parsePlaytestReport(JSON.parse(fs.readFileSync(target, "utf8")));
  if (path.basename(target) !== report.sessionId + ".json") throw new PlaytestError(400, "저장된 세션 ID가 일치하지 않습니다.");
  return report;
}

function cohortTestSessions(folder: string, build: string) {
  return new Set(loadPlaytestCohort(folder, build, "test", id => readReport(path.join(folder, id + ".json")))
    .participants.map(entry => entry.sessionId));
}

export function playtestEvidence(projectRoot: string, id: unknown) {
  if (!isPlaytestId(id)) return null;
  const folder = path.join(projectRoot, "playtests");
  if (!fs.existsSync(folder)) return null;
  checkDirectory(folder);
  const target = path.join(folder, id + ".json");
  if (!fs.existsSync(target)) return null;
  const report = readReport(target);
  return { ...summarizePlaytest(report), cohortTest: cohortTestSessions(folder, report.buildGuid).has(id),
    sha256: crypto.createHash("sha256").update(JSON.stringify(report)).digest("hex") };
}

export function outsidePlaytestStatus(projectRoot: string, build: string) {
  if (!isPlaytestId(build)) return outsidePlaytestLabel(null);
  const folder = path.join(projectRoot, "playtests");
  try {
    if (fs.existsSync(folder)) checkDirectory(folder);
    const cohort = loadPlaytestCohort(folder, build, "outside", id => readReport(path.join(folder, id + ".json")));
    return outsidePlaytestLabel(cohortResults(cohort));
  } catch {
    return outsidePlaytestLabel(null);
  }
}

export function listPlaytestSummaries(projectRoot: string) {
  const folder = path.join(projectRoot, "playtests");
  const sessions: PlaytestSummary[] = [];
  let unreadable = 0;
  if (fs.existsSync(folder)) {
    checkDirectory(folder);
    for (const name of fs.readdirSync(folder)) {
      if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
      try { sessions.push(summarizePlaytest(readReport(path.join(folder, name)))); }
      catch { unreadable++; }
    }
  }
  const testByBuild = new Map<string, Set<string>>();
  for (const session of sessions) {
    let test = testByBuild.get(session.buildGuid);
    if (!test) {
      test = cohortTestSessions(folder, session.buildGuid);
      testByBuild.set(session.buildGuid, test);
    }
    if (test.has(session.sessionId)) session.cohortTest = true;
  }
  return { sessions, unreadable };
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= PLAYTEST_MAX_BYTES) parts.push(chunk);
      else {
        parts.length = 0;
        reject(new PlaytestError(413, "기록 파일은 256 KiB까지 가져올 수 있습니다."));
      }
    });
    req.on("end", () => {
      if (size > PLAYTEST_MAX_BYTES) return;
      try { resolve(JSON.parse(Buffer.concat(parts).toString("utf8").replace(/^\uFEFF/, ""))); }
      catch { reject(new PlaytestError(400, "올바른 플레이테스트 JSON 파일을 선택하세요.")); }
    });
    req.on("error", reject);
    req.on("aborted", () => reject(new PlaytestError(400, "기록 가져오기가 중단됐습니다.")));
  });
}

export function playtestApiPlugin(projectsDirectory: string): Plugin {
  return {
    name: "vision-engine-playtest-reports",
    configureServer(server) {
      server.middlewares.use("/api/playtests", (req, res) => {
        const reply = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(JSON.stringify(body));
        };
        void (async () => {
          if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) {
            return reply(403, { ok: false, error: "플레이테스트 가져오기와 조회는 이 PC에서 사용할 수 있습니다." });
          }
          const url = new URL(req.url ?? "/", "http://local");
          const project = url.searchParams.get("project") ?? "";
          if (url.pathname !== "/" || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(project)) {
            throw new PlaytestError(400, "플레이테스트를 열 프로젝트를 확인하세요.");
          }
          const projectRoot = path.join(projectsDirectory, project);
          checkDirectory(projectRoot);
          if (!fs.lstatSync(path.join(projectRoot, "project.json")).isFile()) throw new PlaytestError(404, "프로젝트를 찾을 수 없습니다.");
          const folder = path.join(projectRoot, "playtests");
          if (fs.existsSync(folder)) checkDirectory(folder);
          const id = url.searchParams.get("id");
          const feedback = url.searchParams.get("feedback") === "1";
          if (feedback && !isPlaytestId(id)) throw new PlaytestError(400, "의견을 연결할 세션 ID를 확인하세요.");
          const load = (sessionId: string) => readReport(path.join(folder, sessionId + ".json"));
          const trial = url.searchParams.get("trial");
          if (trial !== null) {
            const build = url.searchParams.get("build");
            if (!isPlaytestId(build) || trial !== "outside" && trial !== "test") throw new PlaytestError(400, "참가자 관찰을 연결할 빌드와 기록 유형을 확인하세요.");
            const read = () => loadPlaytestCohort(folder, build, trial, load);
            if (req.method === "GET") {
              const cohort = read();
              if (url.searchParams.get("download") === "1") {
                res.setHeader("Content-Type", "text/markdown; charset=utf-8");
                res.setHeader("Cache-Control", "no-store");
                res.setHeader("Content-Disposition", `attachment; filename="emberkeeper-trial-${build}-${trial}.md"`);
                return res.end(playtestCohortMarkdown(cohort));
              }
              return reply(200, { ok: true, cohort });
            }
            if (req.method !== "POST") return reply(405, { ok: false, error: "GET·POST만 지원합니다." });
            if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? "")) throw new PlaytestError(415, "JSON 기록을 선택하세요.");
            const input = await readBody(req);
            const lease = acquireWorkspaceLease(projectRoot, { action: "playtest-trial", project });
            try {
              const result = savePlaytestCohortObservation(folder, read(), input, load);
              return reply(result.duplicate ? 200 : 201, { ok: true, ...result });
            } finally { lease.release(); }
          }
          if (req.method === "GET") {
            if (url.searchParams.get("download") === "team") {
              const build = url.searchParams.get("build");
              if (!isPlaytestId(build)) throw new PlaytestError(400, "빌드 GUID를 확인하세요.");
              const { sessions } = listPlaytestSummaries(projectRoot);
              if (!sessions.some(session => session.buildGuid === build)) throw new PlaytestError(404, "빌드에 연결된 플레이테스트 기록이 없습니다.");
              const markdown = renderPlaytestBuildReview(build, sessions, load, folder);
              res.setHeader("Content-Type", "text/markdown; charset=utf-8");
              res.setHeader("Content-Disposition", 'attachment; filename="emberkeeper-playtest-' + build + '.md"');
              return res.end(markdown);
            }
            if (id !== null) {
              if (!isPlaytestId(id)) throw new PlaytestError(400, "세션 ID를 확인하세요.");
              const report = load(id);
              if (feedback) return reply(200, { ok: true, feedback: readPlaytestFeedback(folder, report) });
              if (url.searchParams.get("download") === "1") {
                res.setHeader("Content-Disposition", `attachment; filename="emberkeeper-playtest-${id}.json"`);
                return reply(200, report);
              }
              return reply(200, { ok: true, report });
            }
            return reply(200, { ok: true, ...listPlaytestSummaries(projectRoot) });
          }
          if (req.method !== "POST") return reply(405, { ok: false, error: "GET·POST만 지원합니다." });
          if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? "")) throw new PlaytestError(415, "JSON 기록을 선택하세요.");
          const input = await readBody(req);
          if (feedback && id) {
            const lease = acquireWorkspaceLease(projectRoot, { action: "playtest-feedback", project });
            try {
              const report = load(id);
              if (cohortTestSessions(folder, report.buildGuid).has(id)) throw new PlaytestError(409, "기능 시험 세션의 의견은 기능 시험 관찰에서 기록하세요.");
              const result = appendPlaytestFeedback(folder, report, input);
              return reply(result.duplicate ? 200 : 201, { ok: true, ...result });
            } finally { lease.release(); }
          }
          let report;
          try { report = parsePlaytestReport(input); }
          catch (error) { throw new PlaytestError(400, (error as Error).message); }
          const lease = acquireWorkspaceLease(projectRoot, { action: "playtest-import", project });
          try {
            if (!fs.existsSync(folder)) fs.mkdirSync(folder);
            checkDirectory(folder);
            const target = path.join(folder, report.sessionId + ".json");
            const json = JSON.stringify(report);
            if (fs.existsSync(target)) {
              if (JSON.stringify(readReport(target)) !== json) throw new PlaytestError(409, "같은 세션 ID에 다른 기록이 이미 있습니다.");
              return reply(200, { ok: true, report, duplicate: true });
            }
            savePlaytestJson(target, report);
            return reply(201, { ok: true, report, duplicate: false });
          } finally { lease.release(); }
        })().catch((error: unknown) => {
          if (error instanceof PlaytestError || error instanceof PlaytestFeedbackError) return reply(error.status, { ok: false, error: error.message });
          if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return reply(404, { ok: false, error: "프로젝트 또는 플레이테스트 기록을 찾을 수 없습니다." });
          reply(500, { ok: false, error: "플레이테스트 기록을 읽거나 저장하지 못했습니다." });
        });
      });
    },
  };
}
