import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import connect from "connect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildWorkerApiPlugin, listWindowsBuildReceipts } from "../server/build-worker-api";
import { BUILD_PACKAGE_TYPE } from "../server/build-package";

const target = { unity: "6000.3.10f1", sourceSha256: "a".repeat(64) };
const success = { outcome: "succeeded", exitCode: 0, reason: "completed", buildGuid: "b".repeat(32), artifactSha256: "c".repeat(64), playerDataSha256: "e".repeat(64) };
let server: http.Server;
let directory: string, base: string, time: number;

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "vision-engine-build-workers-"));
  const projects = path.join(directory, "projects");
  for (const project of ["first", "second"]) {
    const folder = path.join(projects, project);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "project.json"), "{}");
  }
  time = 100_000;
  const middlewares = connect();
  const workerScript = path.join(directory, "windows-build-worker.mjs");
  fs.writeFileSync(workerScript, "console.log('worker download fixture')\n");
  const plugin = buildWorkerApiPlugin(directory, projects, { now: () => time, workerScript });
  if (typeof plugin.configureServer !== "function") throw new Error("worker middleware missing");
  await plugin.configureServer({ middlewares } as Parameters<typeof plugin.configureServer>[0]);
  server = http.createServer(middlewares);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/api/build-workers";
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  const resolved = fs.realpathSync(directory);
  if (path.dirname(resolved) !== fs.realpathSync(os.tmpdir())) throw new Error("테스트 임시 폴더 경로가 달라졌습니다.");
  fs.rmSync(resolved, { recursive: true, force: true });
});

function admin(input: unknown, project = "first") {
  return fetch(base + "?project=" + project, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
}

async function enroll() {
  const registered = await (await admin({ action: "enroll", name: "검증 PC" })).json();
  const workerId: string = registered.workerId;
  const token: string = registered.token;
  const instanceId = crypto.randomUUID();
  const worker = (value: Record<string, unknown>, authorization = token) => fetch(base + "/worker", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + authorization },
    body: JSON.stringify({ workerId, instanceId, ...value }),
  });
  const poll = (value = target, packageDelivery = false) => worker({ action: "poll", target: value, packageDelivery });
  const submit = () => admin({ action: "submit", workerId, requestId: crypto.randomUUID() });
  const listed = async () => (await (await fetch(base + "?project=first")).json()).jobs;
  return { workerId, token, instanceId, worker, poll, submit, listed };
}

function packageFixture() {
  const hash = (data: Buffer | string) => crypto.createHash("sha256").update(data).digest("hex");
  const executables = Buffer.from("Windows player fixture");
  const asset = Buffer.from("Unity data fixture");
  const relative = "Emberkeeper_Data/sharedassets0.assets";
  const result = { ...success, artifactSha256: hash(executables), playerDataSha256: hash(relative + "\0" + hash(asset) + "\n") };
  const files = new Map([
    ["Emberkeeper.exe", executables], ["UnityPlayer.dll", Buffer.from("Unity player library fixture")],
    ["build-result.txt", Buffer.from(`BuildGUID=${result.buildGuid}\nUnity=${target.unity}\n`)],
    [relative, asset],
  ]);
  const body = (options: { invalidPath?: boolean; changeBytes?: boolean; inventory?: unknown; wrongInventoryHash?: boolean } = {}) => {
    const packet = new Map(files);
    if (options.inventory) {
      const content = Buffer.from(JSON.stringify(options.inventory));
      packet.set("packed-assets.json", content);
      packet.set("build-result.txt", Buffer.concat([packet.get("build-result.txt")!,
        Buffer.from("PackedAssetsSHA256=" + (options.wrongInventoryHash ? "0".repeat(64) : hash(content)) + "\r\n")]));
    }
    const metadata = Buffer.from(JSON.stringify({ result, files: [...packet].map(([name, bytes]) => ({
      name: options.invalidPath && name === relative ? "Emberkeeper_Data/../editor.log" : name, bytes: bytes.length, sha256: hash(bytes),
    })) }));
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32LE(metadata.length);
    return { header: Buffer.concat([prefix, metadata]), data: Buffer.concat([...packet.values()].map(bytes =>
      options.changeBytes && bytes === asset ? Buffer.alloc(bytes.length, 0) : bytes)) };
  };
  return { hash, result, body };
}

async function prepareDelivery() {
  const registered = await enroll();
  await registered.poll(target, true);
  const { job: queued } = await (await registered.submit()).json();
  const { job } = await (await registered.poll(target, true)).json();
  expect(job.id).toBe(queued.id);
  const identity = { jobId: job.id, lease: job.lease };
  expect((await registered.worker({ action: "started", ...identity })).status).toBe(200);
  const uploadHeaders = {
    Authorization: "Bearer " + registered.token, "Content-Type": BUILD_PACKAGE_TYPE,
    "X-VE-Worker": registered.workerId, "X-VE-Instance": registered.instanceId, "X-VE-Job": job.id, "X-VE-Lease": job.lease,
  };
  const upload = (packet: ReturnType<ReturnType<typeof packageFixture>["body"]>, headers: Record<string, string> = {}) =>
    fetch(base + "/worker/package", { method: "POST", headers: { ...uploadHeaders, ...headers },
      body: Buffer.concat([packet.header, packet.data]) });
  const download = (project = "first") => fetch(base + "?project=" + project + "&download=" + job.id);
  const finish = (result: unknown) => registered.worker({ action: "finish", ...identity, result });
  const artifactDir = path.join(directory, "build-worker-packages", job.id);
  return { job, uploadHeaders, upload, download, finish, artifactDir, worker: registered };
}

function streamingUpload(packet: ReturnType<ReturnType<typeof packageFixture>["body"]>, headers: Record<string, string>) {
  const request = http.request(base + "/worker/package", { method: "POST", headers: {
    ...headers, "Content-Length": packet.header.length + packet.data.length,
  } });
  const closed = new Promise<number>(resolve => {
    request.on("response", response => { response.resume(); response.once("end", () => resolve(response.statusCode ?? 0)); });
    request.on("error", () => resolve(0));
  });
  request.write(packet.header);
  request.write(packet.data.subarray(0, 3));
  return { request, closed, rest: packet.data.subarray(3) };
}

describe("Windows 빌드 작업 PC", () => {
  it("연결이 끊긴 작업을 재배정하지 않고 같은 임대에서 늦은 결과와 취소를 판정한다", async () => {
    const { worker, poll, submit, listed } = await enroll();
    expect((await submit()).status).toBe(409);
    expect((await poll()).status).toBe(200);
    const queued = await (await submit()).json();
    const second = await (await submit()).json();
    const { job } = await (await poll()).json();
    const proof = { jobId: job.id, lease: job.lease };
    expect(job.id).toBe(queued.job.id);
    expect((await worker({ action: "finish", ...proof, result: success })).status).toBe(409);
    expect((await worker({ action: "started", ...proof, lease: crypto.randomUUID() })).status).toBe(403);
    expect((await worker({ action: "started", ...proof })).status).toBe(200);
    expect((await worker({ action: "finish", ...proof, result: { ...success, playerDataSha256: "" } })).status).toBe(400);
    time += 46_000;
    expect((await listed()).find((row: { id: string }) => row.id === job.id).status).toBe("uncertain");
    const regained = await (await poll()).json();
    expect(regained.job).toMatchObject({ id: job.id, lease: job.lease });
    expect((await admin({ action: "cancel", jobId: job.id })).status).toBe(200);
    expect((await (await poll()).json()).job.cancel).toBe(true);
    expect((await (await worker({ action: "finish", ...proof, result: success })).json()).status).toBe("canceled");
    expect((await (await worker({ action: "finish", ...proof, result: success })).json()).status).toBe("canceled");
    expect((await (await poll()).json()).job.id).toBe(second.job.id);
  });

  it("등록을 철회하면 실행 중인 임대에는 취소를 전달하고 이후 요청은 차단한다", async () => {
    const { workerId, token, worker, poll, submit, listed } = await enroll();
    expect((await worker({ action: "poll", target }, "d".repeat(43))).status).toBe(401);
    expect((await poll()).status).toBe(200);
    expect((await worker({ action: "poll", target, instanceId: crypto.randomUUID() })).status).toBe(409);
    expect((await admin({ action: "submit", workerId, requestId: crypto.randomUUID() }, "second")).status).toBe(404);
    const duplicateId = crypto.randomUUID();
    const queued = await (await admin({ action: "submit", workerId, requestId: duplicateId })).json();
    expect((await (await admin({ action: "submit", workerId, requestId: duplicateId })).json()).job.id).toBe(queued.job.id);
    const waiting = await (await submit()).json();
    const { job } = await (await poll()).json();
    const proof = { jobId: job.id, lease: job.lease };
    expect((await admin({ action: "revoke", workerId })).status).toBe(200);
    expect((await (await poll()).json()).job.cancel).toBe(true);
    expect((await worker({ action: "finish", ...proof, result: { outcome: "canceled", exitCode: null, reason: "canceled" } })).status).toBe(200);
    expect((await (await poll()).json()).revoked).toBe(true);
    expect((await submit()).status).toBe(409);
    expect((await listed()).find((row: { id: string }) => row.id === waiting.job.id).status).toBe("canceled");
    expect(fs.readFileSync(path.join(directory, "build-workers/queue.json"), "utf8")).not.toContain(token);
    expect((await fetch(base + "?project=first", { headers: { "X-Forwarded-For": "192.0.2.2" } })).status).toBe(403);
  });

  it("등록 뒤 지문이 바뀌면 앞서 승인한 빌드를 작업 PC에 전달하지 않는다", async () => {
    const { poll, submit, listed } = await enroll();
    await poll();
    expect((await submit()).status).toBe(200);
    expect((await (await poll({ ...target, sourceSha256: "e".repeat(64) })).json()).job).toBeNull();
    expect((await listed())[0]).toMatchObject({ status: "failed", result: { reason: "source-changed" } });
  });

  it("빌드 전송 증거와 완료 결과가 일치할 때만 프로젝트에서 ZIP을 제공한다", async () => {
    const { job, uploadHeaders, upload, download, finish, artifactDir, worker } = await prepareDelivery();
    const { hash, result, body } = packageFixture();
    expect((await finish(result)).status).toBe(409);
    expect((await upload(body(), { "X-VE-Lease": crypto.randomUUID() })).status).toBe(403);
    expect((await upload(body({ invalidPath: true }))).status).toBe(400);
    expect((await upload(body({ changeBytes: true }))).status).toBe(422);
    expect(fs.readdirSync(artifactDir)).toEqual([]);
    const hasTemporary = () => fs.readdirSync(artifactDir).some(name => name.endsWith(".tmp"));
    const lost = streamingUpload(body(), uploadHeaders);
    await expect.poll(hasTemporary).toBe(true);
    lost.request.destroy();
    await lost.closed;
    await expect.poll(hasTemporary).toBe(false);
    const completed = await (await upload(body())).json();
    expect(completed.bundle).toMatchObject({ fileCount: 4 });
    expect((await download()).status).toBe(404);
    expect((await finish({ ...result, buildGuid: "9".repeat(32) })).status).toBe(409);
    expect((await finish(result)).status).toBe(200);
    expect((await finish(result)).status).toBe(200);
    expect((await download("second")).status).toBe(404);
    const response = await download();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.readUInt32LE()).toBe(0x04034b50);
    expect(bytes.readUInt32LE(bytes.length - 22)).toBe(0x06054b50);
    expect(hash(bytes)).toBe(completed.bundle.sha256);
    expect(response.headers.get("x-content-sha256")).toBe(completed.bundle.sha256);
    const archive = path.join(artifactDir, "windows-player.zip");
    bytes[40] ^= 0xff;
    fs.writeFileSync(archive, bytes);
    expect((await download()).status).toBe(422);
    const records = await worker.listed();
    expect(records[0]).toMatchObject({ id: job.id, bundle: completed.bundle });
  });

  it("취소된 작업은 작성 중인 ZIP을 게시하지 않는다", async () => {
    const { job, uploadHeaders, upload, download, finish, artifactDir } = await prepareDelivery();
    const { result, body } = packageFixture();
    const hasTemporary = () => fs.existsSync(artifactDir) && fs.readdirSync(artifactDir).some(name => name.endsWith(".tmp"));
    const ongoing = streamingUpload(body(), uploadHeaders);
    await expect.poll(hasTemporary).toBe(true);
    expect((await admin({ action: "cancel", jobId: job.id })).status).toBe(200);
    ongoing.request.end(ongoing.rest);
    expect(await ongoing.closed).toBe(409);
    expect((await upload(body())).status).toBe(409);
    expect((await (await finish(result)).json()).status).toBe("canceled");
    expect((await download()).status).toBe(404);
    expect(fs.readdirSync(artifactDir)).toEqual([]);
  });

  it("압축에 포함된 수록 목록의 GUID·파일 해시와 보고서 지문을 함께 검사한다", async () => {
    const { job, upload, finish, artifactDir } = await prepareDelivery();
    const { result, body, hash } = packageFixture();
    const asset = { path: "Assets/Effects/Warning.png", guid: "a".repeat(32), sha256: "c".repeat(64) };
    const inventory = { schema: 1, buildGuid: result.buildGuid, assets: [asset] };
    expect((await upload(body({ inventory, wrongInventoryHash: true }))).status).toBe(422);
    expect((await upload(body({ inventory: { ...inventory, buildGuid: "f".repeat(32) } }))).status).toBe(422);
    expect((await upload(body({ inventory: { ...inventory, assets: [asset, { ...asset, path: "assets/../effects/warning.png" }] } }))).status).toBe(422);
    expect(fs.readdirSync(artifactDir)).toEqual([]);
    expect((await upload(body({ inventory }))).status).toBe(200);
    expect((await finish(result)).status).toBe(200);
    expect(listWindowsBuildReceipts(directory, "first")[0]).toMatchObject({ jobId: job.id,
      inventory: { sha256: hash(JSON.stringify(inventory)), assets: [asset] } });
    expect(listWindowsBuildReceipts(directory, "second")).toEqual([]);
  });

  it("등록 키 없이 로컬 프로젝트에 단일 작업 PC 도구를 내려준다", async () => {
    const response = await fetch(base + "?project=first&tool=win-worker");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="windows-build-worker.mjs"');
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(response.headers.get("x-content-sha256")).toBe(crypto.createHash("sha256").update(bytes).digest("hex"));
    expect(bytes.toString()).toContain("worker download fixture");
    expect((await fetch(base + "?project=missing&tool=win-worker")).status).toBe(404);
  });
});
