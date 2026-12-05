import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { acquireWorkspaceLease, inspectWorkspaceLease, recoverWorkspaceLease } from "../webapp/server/workspace-lease.mjs";

const INPUTS = ["Assets", "Packages", "ProjectSettings"];
const id = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const sha = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return !relative || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

function sourceFiles(directory, relative, copyTo) {
  const location = path.join(directory, relative);
  const stat = fs.lstatSync(location);
  if (stat.isSymbolicLink()) throw new Error("승인한 소스에 심볼릭 링크를 사용할 수 없습니다.");
  if (stat.isFile()) return [relative];
  if (!stat.isDirectory()) throw new Error("지원하는 Unity 입력은 일반 파일과 폴더입니다.");
  if (copyTo) fs.mkdirSync(path.join(copyTo, relative));
  return fs.readdirSync(location).sort().flatMap(name => sourceFiles(directory, path.join(relative, name), copyTo));
}

async function hashFile(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function fingerprint(directory, inputs, copyTo) {
  const digest = crypto.createHash("sha256");
  for (const name of inputs.flatMap(input => sourceFiles(directory, input, copyTo))) {
    const origin = path.join(directory, name);
    if (copyTo) {
      const copy = path.join(copyTo, name);
      fs.copyFileSync(origin, copy, fs.constants.COPYFILE_EXCL);
    }
    digest.update(name.split(path.sep).join("/") + "\0" + await hashFile(origin) + "\n");
  }
  return digest.digest("hex");
}

async function inspect(directory, copyTo) {
  const sourceSha256 = await fingerprint(directory, INPUTS, copyTo);
  const version = fs.readFileSync(path.join(directory, "ProjectSettings/ProjectVersion.txt"), "utf8").match(/^m_EditorVersion: (\S+)/m)?.[1];
  if (!version || !/^\d{4}\.\d+\.\d+[abfp]\d+$/.test(version)) throw new Error("Unity 프로젝트 버전을 읽지 못했습니다.");
  return { unity: version, sourceSha256 };
}

function windowsOutput(jobRoot) {
  const outputs = path.join(jobRoot, "EmberkeeperFirstRoom", "Evidence");
  const names = fs.readdirSync(outputs).filter(name => /^Emberkeeper-Windows-r\d+$/.test(name));
  assert.equal(names.length, 1);
  return path.join(outputs, names[0]);
}

async function buildTransfer(output, result) {
  const files = [];
  for (const entry of ["Emberkeeper.exe", "UnityPlayer.dll", "UnityCrashHandler64.exe", "GameAssembly.dll", "build-result.txt", "packed-assets.json", "Emberkeeper_Data", "MonoBleedingEdge", "D3D12"]) {
    if (!fs.existsSync(path.join(output, entry))) continue;
    for (const file of sourceFiles(output, entry)) {
      const source = path.join(output, file);
      files.push({ name: file.split(path.sep).join("/"), bytes: fs.statSync(source).size, sha256: await hashFile(source) });
    }
  }
  const manifest = Buffer.from(JSON.stringify({ result, files }));
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(manifest.length);
  const bytes = files.reduce((sum, file) => sum + file.bytes, prefix.length + manifest.length);
  async function* body() {
    yield prefix;
    yield manifest;
    for (const { name } of files) yield* fs.createReadStream(path.join(output, name));
  }
  return { bytes, body };
}

function save(file, value) {
  const staging = file + "." + crypto.randomUUID() + ".tmp";
  try {
    const fd = fs.openSync(staging, "wx");
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(staging, file);
  } finally { fs.rmSync(staging, { force: true }); }
}

function running(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

async function work(settings, once) {
  if (process.platform !== "win32") throw new Error("이 프리셋은 Windows Unity 편집기에서 실행할 수 있습니다.");
  const token = process.env.VE_BUILD_WORKER_TOKEN;
  const server = new URL(settings.server);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(server.hostname);
  if ((!loopback && server.protocol !== "https:") || !["http:", "https:"].includes(server.protocol)
    || server.username || server.password || server.search || server.hash || server.pathname !== "/") {
    throw new Error("서버는 HTTPS 주소 또는 이 PC의 루프백 주소를 사용하세요.");
  }
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token) || !id(settings.workerId) || !sha(settings.sourceSha256)) {
    throw new Error("작업 PC ID, 승인한 지문과 VE_BUILD_WORKER_TOKEN을 확인하세요.");
  }
  const source = fs.realpathSync(settings.source);
  const executable = fs.realpathSync(settings.unity);
  assert.equal(path.basename(source), "EmberkeeperFirstRoom", "격리한 EmberkeeperFirstRoom 샌드박스를 지정하세요.");
  assert.equal(path.basename(executable).toLowerCase(), "unity.exe", "Unity Editor를 지정하세요.");
  const stagingRoot = path.resolve(settings.workRoot);
  if (!path.isAbsolute(settings.workRoot) || inside(source, stagingRoot) || inside(stagingRoot, source)) throw new Error("원본과 분리된 작업 폴더를 지정하세요.");
  fs.mkdirSync(stagingRoot, { recursive: true });
  const root = fs.realpathSync(stagingRoot);
  if (inside(source, root) || inside(root, source) || path.parse(root).root === root) throw new Error("원본과 분리된 작업 폴더를 지정하세요.");
  const workLease = acquireWorkspaceLease(root, { action: "build-worker", id: settings.workerId });
  let stop = false;
  const stopSoon = () => { stop = true; };
  process.on("SIGINT", stopSoon);
  try {
    const identity = path.join(root, "worker-instance.json");
    if (!fs.existsSync(identity)) save(identity, { workerId: settings.workerId, instanceId: crypto.randomUUID() });
    const profile = JSON.parse(fs.readFileSync(identity, "utf8"));
    if (profile.workerId !== settings.workerId || !id(profile.instanceId)) throw new Error("다른 등록에는 별도 작업 폴더를 지정하세요.");
    const target = { unity: settings.unityVersion, sourceSha256: settings.sourceSha256 };
    const journalFile = path.join(root, "active-build.json");
    let journal = fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile, "utf8")) : null;
    const store = value => { save(journalFile, value); journal = value; };
    async function send(action, values) {
      const response = await fetch(new URL("/api/build-workers/worker", server), {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        redirect: "error", signal: AbortSignal.timeout(4500),
        body: JSON.stringify({ action, workerId: settings.workerId, instanceId: profile.instanceId, ...values }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        const error = new Error("작업 PC 요청 실패 (" + response.status + ")");
        error.status = response.status;
        throw error;
      }
      return data;
    }
    const poll = () => send("poll", { target, packageDelivery: true });
    const finish = result => ({ outcome: "failed", exitCode: null, ...result });
    function conclude(result) { store({ ...journal, state: "done", result }); }
    const taskkill = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");

    async function deliver(jobId, lease, result) {
      const credentials = { jobId, lease };
      const checked = await send("delivery", credentials);
      if (checked.closed || checked.cancel || checked.packageReady) return result;
      let transfer;
      try { transfer = await buildTransfer(windowsOutput(path.join(root, jobId)), result); }
      catch { return finish({ reason: "transfer-failed", exitCode: result.exitCode }); }
      const controller = new AbortController();
      let confirmed = Date.now(), checking = false;
      const interval = setInterval(async () => {
        if (checking || controller.signal.aborted) return;
        checking = true;
        try {
          const current = await send("delivery", credentials);
          if (current.cancel || current.closed || stop) controller.abort();
          else confirmed = Date.now();
        } catch {
          if (Date.now() - confirmed > checked.leaseMs - 5_000) controller.abort();
        } finally { checking = false; }
      }, 3000);
      try {
        const response = await fetch(new URL("/api/build-workers/worker/package", server), {
          method: "POST", redirect: "error", duplex: "half",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000)]),
          headers: {
            Authorization: "Bearer " + token, "Content-Type": "application/vnd.vision-engine.windows-build",
            "Content-Length": String(transfer.bytes), "X-VE-Job": jobId, "X-VE-Lease": lease,
            "X-VE-Worker": settings.workerId, "X-VE-Instance": profile.instanceId,
          },
          body: transfer.body(),
        });
        if ([400, 413, 415, 422].includes(response.status)) {
          await response.body?.cancel();
          return finish({ reason: "transfer-failed", exitCode: result.exitCode });
        }
        const body = await response.json();
        if (!response.ok || !body.ok) throw new Error("빌드 파일 전송 응답 (" + response.status + ")");
        return result;
      } finally { clearInterval(interval); }
    }

    async function begin(job, leaseMs) {
      const deadline = Date.now() + leaseMs;
      do {
        if (stop) return "canceled";
        try {
          const current = await poll();
          if (current.job?.id !== job.id || current.job.lease !== job.lease) return "lease-lost";
          if (current.job.cancel) return "canceled";
          const started = await send("started", { jobId: job.id, lease: job.lease });
          return started.cancel || stop ? "canceled" : null;
        } catch (error) {
          if (error.status === 401 || error.status === 403) throw error;
          console.warn("빌드 시작 응답을 다시 확인합니다:", error.message);
          await sleep(900);
        }
      } while (Date.now() < deadline);
      return "lease-lost";
    }

    async function execute(job, leaseMs) {
      const jobRoot = path.join(root, job.id);
      const working = path.join(jobRoot, "EmberkeeperFirstRoom");
      const log = path.join(jobRoot, "editor.log");
      if (job.cancel || stop) return finish({ outcome: "canceled", reason: "canceled" });
      if (job.target.unity !== target.unity || job.target.sourceSha256 !== target.sourceSha256) return finish({ reason: "source-changed" });
      try {
        const sourceState = await inspect(source);
        if (sourceState.unity !== target.unity || sourceState.sourceSha256 !== target.sourceSha256) return finish({ reason: "source-changed" });
        fs.mkdirSync(jobRoot);
        fs.mkdirSync(working);
        await inspect(source, working);
        if ((await inspect(working)).sourceSha256 !== target.sourceSha256) return finish({ reason: "source-changed" });
      } catch { return finish({ reason: "snapshot-failed" }); }

      // The server can reserve this preset and its pinned inputs. Paths, flags and editor code stay on the worker.
      const waiting = await begin(job, leaseMs);
      if (waiting) return finish({ outcome: waiting === "canceled" ? "canceled" : "failed", reason: waiting });
      store({ ...journal, state: "starting" });
      const env = { ...process.env };
      delete env.VE_BUILD_WORKER_TOKEN;
      const child = spawn(executable, ["-batchmode", "-quit", "-nographics", "-projectPath", working,
        "-executeMethod", "EmberkeeperBuild.BuildWindows", "-logFile", log],
      { cwd: working, windowsHide: true, shell: false, stdio: "ignore", env });
      let exited = false, exitCode = null;
      const terminal = new Promise(resolve => {
        child.once("error", () => { exited = true; resolve(); });
        child.once("exit", code => { exited = true; exitCode = code; resolve(); });
      });
      try {
        if (child.pid) workLease.trackChild(child.pid);
        store({ ...journal, state: "running", pid: child.pid ?? null });
      } catch (error) {
        if (child.pid && !exited) spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        await terminal;
        throw error;
      }
      let confirmed = Date.now(), aborted = "", sentStop = false;
      const deadline = Date.now() + 20 * 60_000;
      while (!exited) {
        await sleep(1100);
        if (exited) break;
        try {
          const current = await poll();
          if (current.job?.id !== job.id || current.job.lease !== job.lease) aborted ||= "lease-lost";
          else {
            confirmed = Date.now();
            if (current.job.cancel) aborted ||= "canceled";
          }
        } catch {
          if (Date.now() - confirmed > leaseMs - 5_000) aborted ||= "lease-lost";
        }
        if (stop) aborted ||= "canceled";
        if (Date.now() > deadline) aborted ||= "editor-failed";
        if (aborted && !sentStop && !exited && child.pid) {
          const ended = spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
          sentStop = ended.status === 0;
        }
      }
      if (aborted) return finish({ outcome: aborted === "canceled" ? "canceled" : "failed", exitCode, reason: aborted });
      if (exitCode !== 0) return finish({ reason: "editor-failed", exitCode });
      try {
        const output = windowsOutput(jobRoot);
        const manifest = fs.readFileSync(path.join(output, "build-result.txt"), "utf8");
        const buildGuid = manifest.match(/^BuildGUID=([a-f0-9]{32})\r?$/m)?.[1];
        assert.ok(buildGuid);
        assert.equal(manifest.match(/^Unity=(\S+)\r?$/m)?.[1], target.unity);
        return { outcome: "succeeded", exitCode, reason: "completed", buildGuid,
          artifactSha256: await hashFile(path.join(output, "Emberkeeper.exe")),
          playerDataSha256: await fingerprint(output, ["Emberkeeper_Data"]) };
      } catch { return finish({ reason: "invalid-artifact", exitCode }); }
    }

    let inspectBeforePolling = true;
    while (!stop || journal) {
      if (!journal && inspectBeforePolling) {
        const actual = await inspect(source);
        if (actual.unity !== target.unity || actual.sourceSha256 !== target.sourceSha256) {
          throw new Error("현재 Unity 소스가 승인한 버전·지문과 다릅니다. inspect로 다시 검사하고 변경 내용을 확인한 뒤 작업 PC 설정을 갱신하세요.");
        }
        inspectBeforePolling = false;
      }
      try {
        if (journal?.state === "done") {
          if (journal.result.outcome === "succeeded") {
            const prepared = await deliver(journal.jobId, journal.lease, journal.result);
            if (prepared !== journal.result) conclude(prepared);
          }
          const result = await send("finish", { jobId: journal.jobId, lease: journal.lease, result: journal.result });
          fs.unlinkSync(journalFile);
          console.log("빌드 기록 저장", journal.jobId, result.status);
          journal = null;
          if (once || stop) return;
          inspectBeforePolling = true;
          continue;
        }
        if (journal) {
          // A restarted process cannot observe its predecessor's exit event. Keep the lease until the recorded process is gone.
          if (journal.state === "starting") throw new Error("빌드 시작 경계에서 중단된 작업을 먼저 확인하세요. 같은 작업을 다시 실행하지 않습니다.");
          if (journal.pid && running(journal.pid)) { await poll(); await sleep(2000); continue; }
          conclude(finish({ reason: "interrupted" }));
          continue;
        }
        const response = await poll();
        if (response.revoked || stop) return;
        const job = response.job;
        if (!job) { await sleep(1600); continue; }
        if (!id(job.id) || !id(job.lease)) throw new Error("올바른 빌드 요청이 아닙니다.");
        store({ jobId: job.id, lease: job.lease, state: "preparing" });
        conclude(await execute(job, response.leaseMs));
      } catch (error) {
        if (error.status === 401 || error.status === 403 || error.status === 409 || journal?.state === "starting") throw error;
        if (stop) throw error;
        console.warn("작업 PC 연결을 다시 확인합니다:", error.message);
        await sleep(2000);
      }
    }
  } finally {
    process.off("SIGINT", stopSoon);
    workLease.release();
  }
}

const [action, argument] = process.argv.slice(2);
try {
  if (action === "inspect" && argument) {
    const source = fs.realpathSync(argument);
    assert.equal(path.basename(source), "EmberkeeperFirstRoom", "격리한 EmberkeeperFirstRoom 샌드박스를 지정하세요.");
    console.log(JSON.stringify(await inspect(source), null, 2));
  } else if (action === "run" && argument) {
    await work(JSON.parse(fs.readFileSync(argument, "utf8").replace(/^\uFEFF/, "")), process.argv.includes("--once"));
  } else if ((action === "inspect-lock" || action === "recover-lock") && argument) {
    const root = fs.realpathSync(argument);
    if (!fs.existsSync(path.join(root, "worker-instance.json"))) throw new Error("등록한 작업 PC의 작업 폴더를 지정하세요.");
    const lease = inspectWorkspaceLease(root);
    if (lease && lease.owner?.action !== "build-worker") throw new Error("작업 PC가 만든 잠금이 아닙니다.");
    if (action === "recover-lock") {
      const token = process.argv[4];
      if (!lease || token !== lease.token) throw new Error("inspect-lock으로 확인한 잠금 ID를 지정하세요.");
      recoverWorkspaceLease(root, token);
      console.log("종료가 확인된 작업 PC 잠금을 해제했습니다.");
    } else console.log(JSON.stringify(lease ? {
      locked: true, token: lease.token, pid: lease.pid, childPid: lease.childPid, ownerAlive: lease.ownerAlive, childAlive: lease.childAlive,
    } : { locked: false }, null, 2));
  } else {
    throw new Error("사용법: windows-build-worker.mjs inspect <샌드박스> | run <설정 파일> [--once] | inspect-lock <작업 폴더> | recover-lock <작업 폴더> <잠금 ID>");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
