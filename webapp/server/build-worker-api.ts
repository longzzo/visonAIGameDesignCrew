import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Plugin } from "vite";
import type { BuildAssetInventory, BuildBundle, BuildJobView, BuildResult, BuildTarget, BuildWorkerView, WindowsBuildReceipt } from "../shared/build-workers.ts";
import { acquireWorkspaceLease, inspectWorkspaceLease, recoverWorkspaceLease } from "./workspace-lease.mjs";
import { BuildPackageError, receiveBuildPackage } from "./build-package.ts";

const LEASE_MS = 45_000;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isId = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);
const isHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const tokenHash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
const queueFile = (dataRoot: string) => path.join(dataRoot, "build-workers", "queue.json");

type Worker = Omit<BuildWorkerView, "online"> & { project: string; secretHash: string; instance?: string; seenAt?: number; packageDelivery?: boolean };
type Job = Omit<BuildJobView, "status"> & {
  project: string; requestId: string; phase: "queued" | "leased" | "running" | "succeeded" | "failed" | "canceled";
  lease?: string; expiresAt?: number; cancel?: boolean;
  requiresPackage?: boolean; upload?: { bundle: BuildBundle; proof: BuildResult; inventory?: BuildAssetInventory };
};
type State = { workers: Worker[]; jobs: Job[] };
class BuildError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const closed = (job: Job) => job.phase === "succeeded" || job.phase === "failed" || job.phase === "canceled";
const claim = (job: Job) => ({
  id: job.id, lease: job.lease, target: job.target, cancel: Boolean(job.cancel), packageReady: Boolean(job.upload),
});
const history = (job: Job, event: Job["history"][number]["event"], at: number) => job.history.push({ at, event });
function jobView(job: Job, now: number): BuildJobView {
  const status = closed(job) || job.phase === "queued" ? job.phase
    : job.cancel ? "canceling" : (job.expiresAt ?? 0) < now ? "uncertain" : job.phase;
  return { id: job.id, workerId: job.workerId, target: job.target, status, createdAt: job.createdAt,
    history: job.history, result: job.result, bundle: job.phase === "succeeded" ? job.upload?.bundle : undefined };
}
function requestCancel(job: Job, now: number) {
  if (closed(job) || job.cancel) return;
  job.cancel = true;
  history(job, "cancelRequested", now);
  if (job.phase === "queued") {
    job.phase = "canceled";
    history(job, "canceled", now);
  }
}

function matchTarget(input: unknown): BuildTarget {
  const value = input as Partial<BuildTarget> | null;
  if (!value || typeof value.unity !== "string" || !/^\d{4}\.\d+\.\d+[abfp]\d+$/.test(value.unity)
    || !isHash(value.sourceSha256)) throw new BuildError(400, "승인한 Unity 버전과 소스 지문을 확인하세요.");
  return { unity: value.unity, sourceSha256: value.sourceSha256 };
}

function matchResult(input: unknown): BuildResult {
  const value = input as Partial<BuildResult> | null;
  if (!value || (value.exitCode !== null && !Number.isInteger(value.exitCode))) throw new BuildError(400, "작업 결과를 확인하세요.");
  const { outcome, exitCode, reason, buildGuid, artifactSha256, playerDataSha256 } = value;
  if (outcome === "succeeded" && exitCode === 0 && reason === "completed"
    && typeof buildGuid === "string" && /^[a-f0-9]{32}$/.test(buildGuid) && isHash(artifactSha256) && isHash(playerDataSha256)) {
    return { outcome, exitCode, reason, buildGuid, artifactSha256, playerDataSha256 };
  }
  if ((outcome === "failed" || outcome === "canceled") && reason && [
    "source-changed", "snapshot-failed", "editor-failed", "invalid-artifact", "transfer-failed", "canceled", "lease-lost", "interrupted",
  ].includes(reason)) return { outcome, exitCode: exitCode as number | null, reason };
  throw new BuildError(400, "빌드 상태·종료 코드·산출물 해시를 확인하세요.");
}

function jsonRequest(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= 16_384) chunks.push(chunk);
      else { chunks.length = 0; reject(new BuildError(413, "작업 요청이 너무 큽니다.")); }
    });
    req.on("end", () => {
      if (size > 16_384) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
        resolve(body);
      } catch { reject(new BuildError(400, "JSON 요청을 확인하세요.")); }
    });
    req.on("aborted", () => reject(new BuildError(400, "요청이 중단됐습니다.")));
    req.on("error", reject);
  });
}

function workerToken(req: IncomingMessage) {
  const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) throw new BuildError(401, "작업 PC 등록 키가 필요합니다.");
  return Buffer.from(tokenHash(token), "hex");
}

function authenticatedWorker(state: State, workerId: unknown, instance: unknown, token: Buffer) {
  if (!isId(workerId) || !isId(instance)) throw new BuildError(400, "작업 PC ID를 확인하세요.");
  const worker = state.workers.find(entry => entry.id === workerId);
  if (!worker || !crypto.timingSafeEqual(Buffer.from(worker.secretHash, "hex"), token)) throw new BuildError(401, "작업 PC 등록 키가 일치하지 않습니다.");
  if (worker.instance && worker.instance !== instance) throw new BuildError(409, "이 등록은 다른 작업 PC 프로필에 연결되어 있습니다.");
  return worker;
}

function readQueue(dataRoot: string): State {
  const file = queueFile(dataRoot);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) as State : { workers: [], jobs: [] };
}

function packageDirectory(dataRoot: string, jobId: string, create: boolean) {
  if (!isId(jobId)) throw new BuildError(400, "빌드 작업 ID를 확인하세요.");
  const directory = path.join(dataRoot, "build-worker-packages", jobId);
  if (create) fs.mkdirSync(directory, { recursive: true });
  const expected = path.join(fs.realpathSync(dataRoot), "build-worker-packages", jobId);
  if (path.relative(expected, fs.realpathSync(directory))) throw new BuildError(400, "빌드 패키지 저장 폴더를 확인하세요.");
  return directory;
}

export function listWindowsBuildReceipts(dataRoot: string, project: string): WindowsBuildReceipt[] {
  return readQueue(dataRoot).jobs.flatMap(job => {
    const result = job.result;
    if (job.project !== project || job.phase !== "succeeded" || !job.upload || !result?.buildGuid || !result.playerDataSha256) return [];
    return [{ jobId: job.id, buildGuid: result.buildGuid, sourceSha256: job.target.sourceSha256, playerDataSha256: result.playerDataSha256,
      bundle: job.upload.bundle, inventory: job.upload.inventory, createdAt: job.createdAt }];
  }).reverse();
}

async function openVerifiedPackage(dataRoot: string, jobId: string, bundle: BuildBundle) {
  const archive = path.join(packageDirectory(dataRoot, jobId, false), "windows-player.zip");
  const stat = await fs.promises.lstat(archive).catch(() => null);
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size !== bundle.bytes) throw new BuildError(422, "보관한 빌드 패키지의 크기가 일치하지 않습니다.");
  const handle = await fs.promises.open(archive, "r");
  try {
    const hash = crypto.createHash("sha256");
    for await (const chunk of handle.createReadStream({ start: 0, autoClose: false })) hash.update(chunk);
    if (hash.digest("hex") !== bundle.sha256) throw new BuildError(422, "보관한 빌드 패키지의 해시가 일치하지 않습니다.");
    return handle;
  } catch (error) { await handle.close(); throw error; }
}

export async function verifyWindowsBuildReceipt(dataRoot: string, receipt: WindowsBuildReceipt) {
  const handle = await openVerifiedPackage(dataRoot, receipt.jobId, receipt.bundle);
  await handle.close();
}

export function buildWorkerApiPlugin(dataRoot: string, projects: string, { now = Date.now, workerScript }: {
  now?: () => number; workerScript?: string;
} = {}): Plugin {
  const root = path.join(dataRoot, "build-workers");
  const file = queueFile(dataRoot);
  const read = () => readQueue(dataRoot);
  function mutate<T>(run: (state: State) => T) {
    fs.mkdirSync(root, { recursive: true });
    const oldLease = inspectWorkspaceLease(root);
    if (oldLease && !oldLease.alive && !oldLease.externalPending
      && (oldLease.owner as { action?: string })?.action === "build-worker-queue") {
      recoverWorkspaceLease(root, oldLease.token);
    }
    const lease = acquireWorkspaceLease(root, { action: "build-worker-queue" });
    try {
      const state = read();
      const result = run(state);
      const staging = file + "." + crypto.randomUUID() + ".tmp";
      try {
        const fd = fs.openSync(staging, "wx");
        try { fs.writeFileSync(fd, JSON.stringify(state)); fs.fsyncSync(fd); }
        finally { fs.closeSync(fd); }
        fs.renameSync(staging, file);
      } finally { fs.rmSync(staging, { force: true }); }
      return result;
    } finally { lease.release(); }
  }
  async function acceptPackage(req: IncomingMessage) {
    const token = workerToken(req);
    const workerId = req.headers["x-ve-worker"], instance = req.headers["x-ve-instance"];
    const jobId = req.headers["x-ve-job"], leaseId = req.headers["x-ve-lease"];
    if (!isId(jobId) || !isId(leaseId)) throw new BuildError(400, "전송할 빌드 작업을 확인하세요.");
    const allowed = (state: State) => {
      const worker = authenticatedWorker(state, workerId, instance, token);
      const job = state.jobs.find(entry => entry.id === jobId && entry.workerId === worker.id);
      if (!worker.instance || !job || job.lease !== leaseId) throw new BuildError(403, "작업 임대가 일치하지 않습니다.");
      if (!worker.enabled || job.cancel || job.phase !== "running" || (job.expiresAt ?? 0) < now()) {
        throw new BuildError(409, "이 작업의 패키지 전송 권한이 종료되었습니다.");
      }
      return job;
    };
    const current = allowed(read());
    if (current.upload) return { ok: true, bundle: current.upload.bundle };
    const directory = packageDirectory(dataRoot, jobId, true);
    const old = inspectWorkspaceLease(directory);
    if (old && !old.alive && !old.externalPending && (old.owner as { action?: string })?.action === "worker-upload") {
      recoverWorkspaceLease(directory, old.token);
    }
    const uploadLock = acquireWorkspaceLease(directory, { action: "worker-upload" });
    const stage = path.join(directory, "payload-" + crypto.randomUUID() + ".tmp");
    try {
      for (const name of fs.readdirSync(directory)) {
        if (/^payload-[a-f0-9-]{36}\.tmp$/.test(name)) fs.rmSync(path.join(directory, name), { force: true });
      }
      const recorded = allowed(read());
      if (recorded.upload) return { ok: true, bundle: recorded.upload.bundle };
      const received = await receiveBuildPackage(req, stage, recorded.target, matchResult);
      return mutate(state => {
        const job = allowed(state);
        fs.renameSync(stage, path.join(directory, "windows-player.zip"));
        job.upload = received;
        history(job, "packageReceived", now());
        return { ok: true, bundle: received.bundle };
      });
    } finally {
      try { fs.rmSync(stage, { force: true }); }
      finally { uploadLock.release(); }
    }
  }
  return { name: "vision-engine-build-worker", configureServer(server) {
    server.middlewares.use("/api/build-workers", (req, res) => {
      const reply = (code: number, value: unknown) => {
        res.statusCode = code;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify(value));
      };
      void (async () => {
        const url = new URL(req.url || "/", "http://local");
        if (url.pathname === "/worker/package" && req.method === "POST") {
          return reply(200, await acceptPackage(req));
        }
        if (url.pathname === "/worker" && req.method === "POST") {
          const provided = workerToken(req);
          const input = await jsonRequest(req);
          return reply(200, mutate(state => {
            const worker = authenticatedWorker(state, input.workerId, input.instanceId, provided);
            const time = now();
            if (input.action === "poll") {
              if (!worker.instance) worker.instance = input.instanceId as string;
              worker.seenAt = time;
              const target = matchTarget(input.target);
              worker.target = target;
              worker.packageDelivery = input.packageDelivery === true;
              const active = state.jobs.find(job => job.workerId === worker.id && (job.phase === "leased" || job.phase === "running"));
              if (active) {
                active.expiresAt = time + LEASE_MS;
                return { ok: true, leaseMs: LEASE_MS, job: claim(active) };
              }
              if (!worker.enabled) return { ok: true, revoked: true, leaseMs: LEASE_MS, job: null };
              const next = state.jobs.find(job => job.workerId === worker.id && job.phase === "queued");
              if (next && next.target.sourceSha256 === target.sourceSha256 && next.target.unity === target.unity) {
                next.phase = "leased";
                next.lease = crypto.randomUUID();
                next.expiresAt = time + LEASE_MS;
                history(next, "claimed", time);
                return { ok: true, leaseMs: LEASE_MS, job: claim(next) };
              }
              if (next) {
                next.phase = "failed";
                next.result = { outcome: "failed", exitCode: null, reason: "source-changed" };
                history(next, "failed", time);
              }
              return { ok: true, leaseMs: LEASE_MS, job: null };
            }
            const job = state.jobs.find(entry => entry.id === input.jobId && entry.workerId === worker.id);
            if (!worker.instance || !job?.lease || input.lease !== job.lease) throw new BuildError(403, "작업 임대가 일치하지 않습니다.");
            if (input.action === "delivery") {
              const cancel = !worker.enabled || Boolean(job.cancel);
              if (!closed(job) && !cancel && job.phase === "running") {
                job.expiresAt = time + LEASE_MS;
                worker.seenAt = time;
              }
              return { ok: true, closed: closed(job), cancel, packageReady: Boolean(job.upload), leaseMs: LEASE_MS };
            }
            if (input.action === "started" && !closed(job)) {
              if (job.cancel) return { ok: true, cancel: true };
              if ((job.expiresAt ?? 0) < time) throw new BuildError(409, "작업 임대가 만료되었습니다.");
              if (job.phase === "leased") {
                job.phase = "running";
                history(job, "started", time);
              }
              return { ok: true, cancel: false };
            }
            if (input.action === "finish") {
              const result = matchResult(input.result);
              if (closed(job)) {
                if (JSON.stringify(job.result) !== JSON.stringify(result)) throw new BuildError(409, "이미 다른 결과로 종료한 작업입니다.");
              } else {
                if (result.outcome === "succeeded" && job.phase !== "running") throw new BuildError(409, "실행 기록이 없는 빌드는 완료할 수 없습니다.");
                if (result.outcome === "succeeded" && !job.cancel && (job.requiresPackage || job.upload)
                  && JSON.stringify(job.upload?.proof) !== JSON.stringify(result)) {
                  throw new BuildError(409, "검증한 빌드 파일과 일치하는 완료 기록이 필요합니다.");
                }
                job.result = result;
                job.phase = job.cancel ? "canceled" : result.outcome;
                history(job, job.phase, time);
              }
              return { ok: true, status: job.phase };
            }
            throw new BuildError(400, "지원하는 작업 PC 요청을 확인하세요.");
          }));
        }
        const host = req.headers.host ?? "";
        if (url.pathname !== "/" || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")
          || !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
          || req.headers.forwarded || req.headers["x-forwarded-for"]) {
          throw new BuildError(403, "작업 PC 등록·빌드 요청은 이 PC의 Vision Engine에서 할 수 있습니다.");
        }
        const project = url.searchParams.get("project") || "";
        if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(project) || !fs.existsSync(path.join(projects, project, "project.json"))) {
          throw new BuildError(404, "작업 PC를 연결할 프로젝트를 확인하세요.");
        }
        const time = now();
        if (req.method === "GET") {
          if (url.searchParams.get("tool") === "win-worker") {
            if (!workerScript || !fs.existsSync(workerScript)) throw new BuildError(404, "Windows 작업 PC 도구를 찾을 수 없습니다.");
            const body = await fs.promises.readFile(workerScript);
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("Content-Type", "application/octet-stream");
            res.setHeader("X-Content-Type-Options", "nosniff");
            res.setHeader("Content-Disposition", 'attachment; filename="windows-build-worker.mjs"');
            res.setHeader("X-Content-SHA256", crypto.createHash("sha256").update(body).digest("hex"));
            res.end(body);
            return;
          }
          const state = read();
          const download = url.searchParams.get("download");
          if (download !== null) {
            const job = isId(download) && state.jobs.find(entry => entry.id === download && entry.project === project);
            if (!job || job.phase !== "succeeded" || !job.upload) throw new BuildError(404, "이 프로젝트의 다운로드 가능한 빌드를 찾을 수 없습니다.");
            const { bundle } = job.upload;
            const handle = await openVerifiedPackage(dataRoot, job.id, bundle);
            try {
              res.setHeader("Cache-Control", "no-store");
              res.setHeader("Content-Type", "application/zip");
              res.setHeader("Content-Disposition", `attachment; filename="Emberkeeper-Windows-${job.result?.buildGuid}.zip"`);
              res.setHeader("Content-Length", bundle.bytes);
              res.setHeader("X-Content-SHA256", bundle.sha256);
              await pipeline(handle.createReadStream({ start: 0, autoClose: false }), res);
            } finally { await handle.close(); }
            return;
          }
          return reply(200, { ok: true, workers: state.workers.filter(worker => worker.project === project).map(worker => ({
            id: worker.id, name: worker.name, enabled: worker.enabled, target: worker.target,
            online: worker.enabled && time - (worker.seenAt ?? 0) < LEASE_MS,
          })), jobs: state.jobs.filter(job => job.project === project).map(job => jobView(job, time)).reverse() });
        }
        if (req.method !== "POST") throw new BuildError(405, "GET·POST만 지원합니다.");
        if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] ?? "")) throw new BuildError(415, "JSON 요청을 확인하세요.");
        const input = await jsonRequest(req);
        return reply(200, mutate(state => {
          if (input.action === "enroll") {
            if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 60) throw new BuildError(400, "작업 PC 이름을 입력하세요.");
            const token = crypto.randomBytes(32).toString("base64url");
            const worker = { id: crypto.randomUUID(), name: input.name.trim(), enabled: true, secretHash: tokenHash(token), project };
            state.workers.push(worker);
            return { ok: true, workerId: worker.id, token };
          }
          if (input.action === "cancel") {
            const job = state.jobs.find(entry => entry.id === input.jobId && entry.project === project);
            if (!job) throw new BuildError(404, "이 프로젝트에 빌드 작업이 없습니다.");
            requestCancel(job, time);
            return { ok: true, job: jobView(job, time) };
          }
          const worker = state.workers.find(entry => entry.id === input.workerId && entry.project === project);
          if (!worker) throw new BuildError(404, "이 프로젝트에 등록한 작업 PC를 찾을 수 없습니다.");
          if (input.action === "revoke") {
            worker.enabled = false;
            state.jobs.filter(job => job.workerId === worker.id).forEach(job => requestCancel(job, time));
            return { ok: true };
          }
          if (input.action === "submit") {
            if (!isId(input.requestId)) throw new BuildError(400, "빌드 요청 ID를 확인하세요.");
            const prior = state.jobs.find(entry => entry.project === project && entry.requestId === input.requestId);
            if (prior) {
              if (prior.workerId !== worker.id) throw new BuildError(409, "같은 요청이 다른 작업 PC에 등록되어 있습니다.");
              return { ok: true, job: jobView(prior, time), duplicate: true };
            }
            if (!worker.enabled || !worker.target || time - (worker.seenAt ?? 0) >= LEASE_MS) throw new BuildError(409, "이 작업 PC의 연결과 허용 빌드를 먼저 확인하세요.");
            const job: Job = { id: crypto.randomUUID(), workerId: worker.id, project, requestId: input.requestId, phase: "queued",
              target: worker.target, requiresPackage: worker.packageDelivery === true, createdAt: time, history: [{ event: "queued", at: time }] };
            state.jobs.push(job);
            return { ok: true, job: jobView(job, time) };
          }
          throw new BuildError(400, "작업 PC 요청을 확인하세요.");
        }));
      })().catch((error: unknown) => {
        if (res.headersSent || res.destroyed) { if (!res.destroyed) res.destroy(); return; }
        res.removeHeader("Content-Length");
        res.removeHeader("Content-Disposition");
        res.removeHeader("X-Content-SHA256");
        const known = error instanceof BuildError || error instanceof BuildPackageError;
        reply(known ? error.status : 500, { ok: false, error: known ? error.message : "작업 PC 기록을 저장하거나 읽을 수 없습니다." });
      });
    });
  }};
}
