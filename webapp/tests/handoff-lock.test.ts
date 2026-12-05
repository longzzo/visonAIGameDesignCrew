import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { gzipSync, gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveHandoff, readHandoff, updateHandoff, inspectHandoffStoreLock, recoverHandoffStoreLock } from "../server/handoff-store.mjs";
import { createProjectBackup, restoreProjectBackup } from "../server/backup-store.mjs";

describe("인수인계 저장 잠금 복구", () => {
  let temp: string, record: any;
  const project = "test";
  const folder = () => path.join(temp, "workspace/projects/test/handoffs");
  const lockFile = () => path.join(folder(), ".store.lock");
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-handoff-lock-")); vi.stubEnv("VE_DATA_ROOT", temp);
    fs.mkdirSync(path.join(temp, "workspace/projects/test"), { recursive: true });
    fs.writeFileSync(path.join(temp, "workspace/projects/test/project.json"), '{"name":"복구 검증"}');
    record = saveHandoff(project, { title: "복구 검증", format: "text", text: "목표: 기존 원문 보존" }, { storeOriginal: true }).record;
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
  const deadPid = () => {
    const result = spawnSync(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true, timeout: 5000 });
    expect(result.status).toBe(0); return result.pid;
  };
  it("잠금 없는 조회는 파일을 만들지 않고 살아 있는 오래된 잠금은 해제하지 않는다", () => {
    expect(inspectHandoffStoreLock(project)).toEqual({ locked: false, recovering: false, canRecover: false });
    const files = fs.readdirSync(folder());
    fs.writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, at: 0 }));
    const inspected = inspectHandoffStoreLock(project);
    expect(inspected).toMatchObject({ alive: true, canRecover: false, ownerKnown: true });
    expect(() => updateHandoff(project, record.id, record.revision, record.items)).toThrow(/사용 중/);
    expect(() => recoverHandoffStoreLock(project, inspected.hash!, true)).toThrow(/종료/);
    expect(fs.readdirSync(folder()).length).toBe(files.length + 1); expect(readHandoff(project, record.id)).toEqual(record);
  });
  it("실제 저장 프로세스를 잠금 기록 직후 종료한 뒤 원문 손실 없이 복구한다", () => {
    const module = new URL("../server/handoff-store.mjs", import.meta.url).href;
    const script = `import fs from 'node:fs'; import {updateHandoff,readHandoff} from ${JSON.stringify(module)};
      const original=fs.writeFileSync; fs.writeFileSync=(file,data,...rest)=>{ original(file,data,...rest); if(typeof data==='string' && data.includes('"token"')) process.exit(73); };
      const record=readHandoff('test',${JSON.stringify(record.id)}); updateHandoff('test',record.id,record.revision,record.items);`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { windowsHide: true, timeout: 5000 });
    expect(child.status, child.stderr.toString()).toBe(73);
    const inspected = inspectHandoffStoreLock(project);
    expect(inspected).toMatchObject({ locked: true, pid: child.pid, alive: false, canRecover: true });
    expect(() => recoverHandoffStoreLock(project, inspected.hash!, false)).toThrow(/확인/);
    const result = recoverHandoffStoreLock(project, inspected.hash!, true);
    expect(result.message).toContain("재시작하지 않았습니다");
    expect(inspectHandoffStoreLock(project).locked).toBe(false); expect(readHandoff(project, record.id)).toEqual(record);
    expect(fs.readdirSync(folder()).some(name => name.startsWith("lock-recovery-"))).toBe(true);
    expect(updateHandoff(project, record.id, record.revision, record.items).revision).toBe(record.revision + 1);
  });
  it("미리보기 이후 교체된 잠금과 잘못된 해시로는 복구하지 않는다", () => {
    fs.writeFileSync(lockFile(), JSON.stringify({ pid: deadPid(), at: 1 }));
    const inspected = inspectHandoffStoreLock(project);
    fs.writeFileSync(lockFile(), JSON.stringify({ pid: deadPid(), at: 2 }));
    expect(() => recoverHandoffStoreLock(project, inspected.hash!, true)).toThrow(/해시/);
    expect(() => recoverHandoffStoreLock(project, "wrong", true)).toThrow(/해시/);
    expect(fs.existsSync(lockFile())).toBe(true);
  });
  it.each(["", "{broken", '{"pid":0}', '{"pid":"123"}', '{}'])("손상·미확인 소유권 %s는 죽은 프로세스로 추정하지 않는다", raw => {
    fs.writeFileSync(lockFile(), raw);
    const state = inspectHandoffStoreLock(project);
    expect(state).toMatchObject({ ownerKnown: false, alive: true, canRecover: false });
    expect(() => recoverHandoffStoreLock(project, state.hash!, true)).toThrow(/종료/);
    expect(fs.readFileSync(lockFile(), "utf8")).toBe(raw);
  });
  it("복구 가드가 있으면 저장·다른 복구를 중지하고 해당 가드를 보존한다", () => {
    fs.writeFileSync(lockFile(), JSON.stringify({ pid: deadPid(), at: 1 }));
    const hash = inspectHandoffStoreLock(project).hash!;
    fs.writeFileSync(`${lockFile()}.recovery`, JSON.stringify({ pid: process.pid }));
    expect(inspectHandoffStoreLock(project)).toMatchObject({ recovering: true, canRecover: false });
    expect(() => updateHandoff(project, record.id, record.revision, record.items)).toThrow(/복구/);
    expect(() => recoverHandoffStoreLock(project, hash, true)).toThrow();
    expect(fs.existsSync(`${lockFile()}.recovery`)).toBe(true);
  });
  it("잠금 하드링크·과대 파일은 내용에 접근하거나 해제하지 않는다", () => {
    const external = path.join(temp, "external.json"); fs.writeFileSync(external, JSON.stringify({ pid: deadPid() })); fs.linkSync(external, lockFile());
    expect(() => inspectHandoffStoreLock(project)).toThrow(/경로/); fs.unlinkSync(lockFile());
    fs.writeFileSync(lockFile(), "x".repeat(2049));
    expect(() => inspectHandoffStoreLock(project)).toThrow(/크기/);
    expect(fs.existsSync(external)).toBe(true);
  });
  it("백업에 직접 들어간 오래된 잠금·복구 가드·임시 파일도 복원하지 않는다", () => {
    const archive = createProjectBackup({ root: temp });
    const document = JSON.parse(gunzipSync(archive.buffer).toString("utf8"));
    for (const name of [".store.lock", ".store.lock.recovery", "interrupted.tmp"]) {
      const data = Buffer.from('{"pid":99999999}');
      document.projects[0].files.push({ path: `handoffs/${name}`, bytes: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex"), data: data.toString("base64") });
    }
    const restored = restoreProjectBackup(gzipSync(Buffer.from(JSON.stringify(document))), { root: temp });
    const directory = path.join(temp, "workspace/projects", restored.imported[0].id, "handoffs");
    expect(fs.readdirSync(directory)).toEqual([`${record.id}.json`]);
    expect(readHandoff(restored.imported[0].id, record.id).source).toEqual(record.source);
  });
});
