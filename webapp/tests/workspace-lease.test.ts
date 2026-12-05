import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquireWorkspaceLease, inspectWorkspaceLease, recoverWorkspaceLease } from "../server/workspace-lease.mjs";

let temp: string;
beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-lease-tree-")); fs.mkdirSync(path.join(temp, "child")); fs.mkdirSync(path.join(temp, "childish")); });
afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));
it("부모·자식은 양방향으로 충돌하고 이름 접두어만 같은 형제는 허용한다", () => {
  const child = path.join(temp, "child");
  const parentLease = acquireWorkspaceLease(temp, {});
  try { expect(() => acquireWorkspaceLease(child, {})).toThrow(/잠금/); } finally { parentLease.release(); }
  const childLease = acquireWorkspaceLease(child, {});
  try {
    expect(() => acquireWorkspaceLease(temp, {})).toThrow(/잠금/);
    const sibling = acquireWorkspaceLease(path.join(temp, "childish"), {}); sibling.release();
  } finally { childLease.release(); }
});
it("디렉터리 별칭도 같은 실제 폴더로 처리한다", () => {
  const alias = path.join(temp, "alias"), target = path.join(temp, "child"); fs.symlinkSync(target, alias, "junction");
  const lease = acquireWorkspaceLease(target, {});
  try { expect(() => acquireWorkspaceLease(alias, {})).toThrow(/잠금/); } finally { lease.release(); }
});
it.skipIf(process.platform !== "win32")("다른 폴더의 잠금을 Windows가 잠시 읽지 못하면 다시 확인한다", () => {
  const first = acquireWorkspaceLease(path.join(temp, "child"), {});
  const originalRead = fs.readFileSync;
  let denied = false;
  const read = vi.spyOn(fs, "readFileSync").mockImplementation(((file, options) => {
    if (!denied && file === first.file) {
      denied = true;
      throw Object.assign(new Error("transient Windows file access"), { code: "EPERM" });
    }
    return originalRead(file, options);
  }) as typeof fs.readFileSync);
  try {
    const second = acquireWorkspaceLease(path.join(temp, "childish"), {});
    second.release();
    expect(denied).toBe(true);
    expect(() => acquireWorkspaceLease(temp, {})).toThrow(/잠금/);
  } finally { read.mockRestore(); first.release(); }
});
it("외부 도구 응답 불명은 소유 프로세스가 종료돼도 일반 복구하지 않는다", () => {
  const moduleUrl = pathToFileURL(path.resolve("server/workspace-lease.mjs")).href;
  const dead = spawnSync(process.execPath, ["--input-type=module", "-e", `import { acquireWorkspaceLease } from ${JSON.stringify(moduleUrl)};
    const lease = acquireWorkspaceLease(process.argv[1], { type: "legacy-mcp" });
    lease.externalPending({ server: "test", tool: "write" });`, temp], { windowsHide: true });
  expect(dead.status, dead.stderr.toString()).toBe(0);
  const lease = inspectWorkspaceLease(temp)!;
  try {
    expect(lease.alive).toBe(false);
    expect(() => recoverWorkspaceLease(temp, lease.token)).toThrow(/외부 도구/);
  } finally { recoverWorkspaceLease(temp, lease.token, { externalStopped: true }); }
});
it("실제 별도 프로세스의 부모·자식 동시 획득에서 두 실행이 함께 진입하지 않는다", async () => {
  const moduleUrl = pathToFileURL(path.resolve("server/workspace-lease.mjs")).href;
  const fixture = path.join(temp, "contender.mjs");
  fs.writeFileSync(fixture, `import { acquireWorkspaceLease } from ${JSON.stringify(moduleUrl)};
let lease; process.send({ready:true});
process.on('message', message => {
  if(message==='start') { try { lease=acquireWorkspaceLease(process.argv[2],{}); process.send({acquired:true}); } catch { process.send({acquired:false}); } }
  if(message==='release') { lease?.release(); process.disconnect(); }
});`);
  for (let i = 0; i < 8; i++) {
    const children = [temp, path.join(temp, "child")].map(root => spawn(process.execPath, [fixture, root], { windowsHide: true, stdio: ["ignore", "ignore", "pipe", "ipc"] }));
    try {
      await Promise.all(children.map(child => new Promise<void>((resolve, reject) => { child.once("message", () => resolve()); child.once("error", reject); })));
      const results = children.map(child => new Promise<boolean>(resolve => child.once("message", (message: any) => resolve(message.acquired))));
      children.forEach(child => child.send("start"));
      const acquired = await Promise.all(results); expect(acquired.filter(Boolean).length).toBeLessThanOrEqual(1);
    } finally {
      const closed = children.map(child => new Promise<void>(resolve => child.once("close", () => resolve())));
      children.forEach(child => child.send("release")); await Promise.all(closed);
    }
    expect(inspectWorkspaceLease(temp)).toBeNull(); expect(inspectWorkspaceLease(path.join(temp, "child"))).toBeNull();
  }
}, 15_000);
it("다른 프로세스가 읽는 동안 잠금 상태를 원자적으로 교체한다", async () => {
  const lease = acquireWorkspaceLease(temp, {});
  const fixture = path.join(temp, "reader.mjs");
  const moduleUrl = pathToFileURL(path.resolve("server/workspace-lease.mjs")).href;
  fs.writeFileSync(fixture, `import {inspectWorkspaceLease} from ${JSON.stringify(moduleUrl)};let stopped=false,reads=0,errors=0;
function read(){try{const value=inspectWorkspaceLease(process.argv[2]);if(!value?.token)errors++;reads++;}catch{errors++;}if(!stopped)setImmediate(read);}
process.on('message',()=>{stopped=true;process.send({reads,errors});process.disconnect();});
read();process.send({ready:true});`);
  const child = spawn(process.execPath, [fixture, temp], { windowsHide: true, stdio: ["ignore", "ignore", "pipe", "ipc"] });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  let stopRequested = false;
  try {
    await new Promise<void>((resolve, reject) => { child.once("message", () => resolve()); child.once("error", reject); });
    for (let i = 0; i < 100; i++) { lease.externalPending({ server: "test", tool: "read" }); lease.externalPending(null); }
    const result = new Promise<any>(resolve => child.once("message", resolve));
    child.send("stop");
    stopRequested = true;
    const report = await result; expect(report).toMatchObject({ errors: 0 }); expect(report.reads).toBeGreaterThan(0);
  } finally {
    if (!stopRequested && child.connected) child.send("stop");
    await closed;
    lease.externalPending(null); lease.release();
  }
});
