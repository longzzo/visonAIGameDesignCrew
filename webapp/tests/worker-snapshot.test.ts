import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);
const script = path.resolve("../scripts/windows-build-worker.mjs");
it.runIf(process.platform === "win32")("승인 지문을 유지하고 빈 Unity 폴더까지 복사한 뒤 시작 직전 취소한다", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-worker-snapshot-"));
  const source = path.join(temp, "EmberkeeperFirstRoom");
  const workRoot = path.join(temp, "work");
  const unity = path.join(temp, "Unity.exe");
  const id = randomUUID(), lease = randomUUID();
  const actions: string[] = [];
  let reason = "";
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    actions.push(body.action);
    if (body.action === "finish") reason = body.result.reason;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, job: { id, lease, target: body.target }, leaseMs: 5000, cancel: body.action === "started" }));
  });
  try {
    for (const folder of ["Assets/FX/Reserved", "Packages", "ProjectSettings"]) fs.mkdirSync(path.join(source, folder), { recursive: true });
    const versionFile = "ProjectSettings/ProjectVersion.txt";
    const versionText = "m_EditorVersion: 6000.3.10f1";
    fs.writeFileSync(path.join(source, versionFile), versionText);
    fs.writeFileSync(unity, "");
    const inspect = async (dir: string) => JSON.parse((await run(process.execPath, [script, "inspect", dir])).stdout);
    const target = await inspect(source);
    const fileHash = createHash("sha256").update(versionText).digest("hex");
    expect(target.sourceSha256).toBe(createHash("sha256").update(versionFile + "\0" + fileHash + "\n").digest("hex"));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const config = path.join(temp, "config.json");
    fs.writeFileSync(config, JSON.stringify({ server: "http://127.0.0.1:" + port, workerId: randomUUID(), source, unity,
      workRoot, unityVersion: target.unity, sourceSha256: target.sourceSha256 }));
    await run(process.execPath, [script, "run", config, "--once"], { timeout: 10000, windowsHide: true,
      env: { ...process.env, VE_BUILD_WORKER_TOKEN: randomBytes(32).toString("base64url") } });
    expect(reason).toBe("canceled");
    expect(actions).toEqual(["poll", "poll", "started", "finish"]);
    const copy = path.join(workRoot, id, "EmberkeeperFirstRoom");
    for (const folder of ["Assets/FX/Reserved", "Packages"]) expect(fs.readdirSync(path.join(copy, folder))).toEqual([]);
    expect(await inspect(copy)).toEqual(target);
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
