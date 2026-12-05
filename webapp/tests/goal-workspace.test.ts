import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyGoalChanges, digest, inspectGoalJournal, snapshotGoalWorkspace } from "../server/goal-workspace.mjs";

describe("승인 범위 내 호스트 파일 적용", () => {
  let temp: string, workdir: string, journal: string;
  const plan = () => ({ workdir, scope: ["Assets/Scripts"] });
  const file = () => path.join(workdir, "Assets/Scripts/Player.cs");
  const change = (content = "new code") => ({ operation: "write", path: "Assets/Scripts/Player.cs", beforeHash: digest("old code"), content });
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-goal-files-"));
    workdir = path.join(temp, "project"); journal = path.join(temp, "attempt-1");
    fs.mkdirSync(path.join(workdir, "Assets/Scripts"), { recursive: true });
    fs.writeFileSync(file(), "old code");
  });
  afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));
  it("변경 전 버전·백업·실제 변경 후 버전을 남기고 중복 적용을 거부한다", () => {
    const before = snapshotGoalWorkspace(plan());
    const applied = applyGoalChanges(plan(), [change()], before.revision, journal);
    expect(fs.readFileSync(file(), "utf8")).toBe("new code");
    expect(fs.readFileSync(path.join(journal, "0.before"), "utf8")).toBe("old code");
    expect(applied.after.revision).not.toBe(before.revision);
    expect(inspectGoalJournal(applied.journal).changes[0].state).toBe("applied");
    expect(() => applyGoalChanges(plan(), [change()], before.revision, journal)).toThrow(/파일이 변경/);
  });
  it("내용이 동일한 제안은 파일을 다시 쓰지 않고 다른 파일만 변경 수에 반영한다", () => {
    const originalTime = new Date("2020-01-01T00:00:00Z");
    fs.utimesSync(file(), originalTime, originalTime);
    const before = snapshotGoalWorkspace(plan());
    const added = { ...change(""), beforeHash: null, path: "Assets/Scripts/Empty.cs" };
    const applied = applyGoalChanges(plan(), [change("old code"), added], before.revision, journal);
    expect(fs.statSync(file()).mtimeMs).toBe(originalTime.getTime());
    expect(applied.changes.map(item => item.path)).toEqual([added.path]);
    expect(fs.readFileSync(path.join(workdir, added.path), "utf8")).toBe("");
    expect(JSON.parse(fs.readFileSync(applied.journal, "utf8")).unchangedPaths).toEqual(["Assets/Scripts/Player.cs"]);
  });
  it.each(["동료 파일 추가", "동료 파일 삭제", "적용 파일 재수정"])("호스트 적용 직후의 %s를 완료 버전으로 채택하지 않는다", mode => {
    const other = path.join(workdir, "Assets/Scripts/Other.cs");
    if (mode === "동료 파일 삭제") fs.writeFileSync(other, "before");
    const before = snapshotGoalWorkspace(plan());
    const rename = fs.renameSync;
    const hook = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      rename(source, target);
      if (target !== file()) return;
      if (mode === "동료 파일 추가") fs.writeFileSync(other, "team edit");
      else if (mode === "동료 파일 삭제") fs.unlinkSync(other);
      else fs.writeFileSync(file(), "team edit");
    });
    try {
      expect(() => applyGoalChanges(plan(), [change()], before.revision, journal)).toThrow(/적용 후 승인 범위/);
    } finally { hook.mockRestore(); }
    const log = inspectGoalJournal(path.join(journal, "changes.json"));
    expect(log.status).toBe("interrupted");
    expect(log.afterRevision).toBeUndefined();
    expect(log.changes[0].applied).toBe(true);
    if (mode === "동료 파일 추가") expect(fs.readFileSync(other, "utf8")).toBe("team edit");
    if (mode === "동료 파일 삭제") expect(fs.existsSync(other)).toBe(false);
    expect(fs.readFileSync(file(), "utf8")).toBe(mode === "적용 파일 재수정" ? "team edit" : "new code");
  });
  it.skipIf(process.platform !== "win32")("Windows에서 승인 범위가 대소문자만 달리해 겹쳐도 같은 파일을 한 번 적용한다", () => {
    const overlapping = { workdir, scope: ["Assets/Scripts", "assets/scripts/player.cs"] };
    const before = snapshotGoalWorkspace(overlapping);
    const result = applyGoalChanges(overlapping, [change()], before.revision, journal);
    expect(result.changes).toHaveLength(1);
    expect(inspectGoalJournal(result.journal).status).toBe("applied");
    expect(fs.readFileSync(file(), "utf8")).toBe("new code");
  });
  it("범위 안 새 파일을 추가할 수 있다", () => {
    const before = snapshotGoalWorkspace(plan());
    applyGoalChanges(plan(), [{ ...change(), path: "Assets/Scripts/Input.cs", beforeHash: null }], before.revision, journal);
    expect(fs.readFileSync(path.join(workdir, "Assets/Scripts/Input.cs"), "utf8")).toBe("new code");
  });
  it.each(["../escape.cs", "Assets/Elsewhere.cs", "Assets/Scripts/../../outside.cs", "C:/outside.cs", "Assets/Scripts/CON", "Assets/Scripts/file:stream"])("범위 탈출 및 특수 경로를 쓰기 전에 거부: %s", target => {
    expect(() => applyGoalChanges(plan(), [{ ...change(), path: target }], snapshotGoalWorkspace(plan()).revision, journal)).toThrow();
    expect(fs.readFileSync(file(), "utf8")).toBe("old code");
    expect(fs.existsSync(journal)).toBe(false);
  });
  it("배열 뒤쪽의 범위 위반도 첫 파일 적용 전에 거부한다", () => {
    expect(() => applyGoalChanges(plan(), [change(), { ...change(), path: "outside.cs" }], snapshotGoalWorkspace(plan()).revision, journal)).toThrow();
    expect(fs.readFileSync(file(), "utf8")).toBe("old code");
  });
  it.each([".env", "package.json", "AGENTS.md", "manifest.json"])("인증·패키지·지침 수정은 추가 승인이 필요: %s", name => {
    expect(() => applyGoalChanges(plan(), [{ ...change(), path: `Assets/Scripts/${name}`, beforeHash: null }], snapshotGoalWorkspace(plan()).revision, journal)).toThrow(/별도 승인/);
  });
  it("사용자가 중간에 바꾼 파일을 덮어쓰지 않는다", () => {
    const before = snapshotGoalWorkspace(plan());
    fs.writeFileSync(file(), "user edit");
    expect(() => applyGoalChanges(plan(), [change()], before.revision, journal)).toThrow(/파일이 변경/);
    expect(fs.readFileSync(file(), "utf8")).toBe("user edit");
  });
  it("중단은 파일을 쓰지 않고 복구 검사는 외부 변경 충돌을 구분한다", () => {
    const signal = AbortSignal.abort();
    expect(() => applyGoalChanges(plan(), [change()], snapshotGoalWorkspace(plan()).revision, journal, signal)).toThrow();
    expect(fs.existsSync(journal)).toBe(false);
    const applied = applyGoalChanges(plan(), [change()], snapshotGoalWorkspace(plan()).revision, journal);
    fs.writeFileSync(file(), "another edit");
    expect(inspectGoalJournal(applied.journal).changes[0].state).toBe("conflict");
  });
  it("하드링크와 디렉터리 링크를 따라 쓰지 않는다", () => {
    const outside = path.join(temp, "outside.cs");
    fs.linkSync(file(), outside);
    expect(() => snapshotGoalWorkspace(plan())).toThrow(/연결 파일/);
    fs.unlinkSync(outside);
    fs.symlinkSync(temp, path.join(workdir, "Assets/Scripts/link"), "junction");
    expect(() => snapshotGoalWorkspace(plan())).toThrow(/연결 파일/);
  });
});
