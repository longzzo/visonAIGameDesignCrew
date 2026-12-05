import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approveGoalPlan, createGoalRecord, listGoalRecords, readGoalRecord, updateGoalDraft, inspectGoalStoreLock, recoverGoalStoreLock } from "../server/goal-store.mjs";
import { createProjectBackup, restoreProjectBackup } from "../server/backup-store.mjs";

describe("프로젝트별 목표 저장과 승인", () => {
  let temp: string;
  const project = "goal-test";
  const plan = () => ({ title: "이동 오류 수정", objective: "키 입력 후 플레이어 이동 오류를 수정한다.",
    acceptanceCriteria: ["입력 중 이동하고 해제 후 멈춘다"], scope: ["Assets/Scripts/Player.cs"],
    testPlan: ["Unity EditMode 이동 테스트 실행"], workdir: temp });
  const projectPath = () => path.join(temp, "workspace", "projects", project);
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-goals-"));
    fs.mkdirSync(projectPath(), { recursive: true });
    fs.writeFileSync(path.join(projectPath(), "project.json"), "{}");
    vi.stubEnv("VE_DATA_ROOT", temp);
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });

  it("기존 회의·정본을 보존하고 새 목표를 초안으로 저장한다", () => {
    fs.writeFileSync(path.join(projectPath(), "jobs.json"), "legacy jobs");
    const goal = createGoalRecord(project, { ...plan(), status: "completed", evidence: [{ result: "passed" }] });
    expect(goal).toMatchObject({ status: "draft", revision: 1, evidence: [], attempts: [], approval: null });
    expect(goal.plan.roles).toEqual({ planner: "codex", implementer: "claude", reviewer: "codex" });
    expect(goal.plan.limits).toEqual({ maxAttempts: 10, maxMinutes: 30, repeatedErrorLimit: 3 });
    expect(listGoalRecords(project)).toEqual([goal]);
    expect(fs.readFileSync(path.join(projectPath(), "jobs.json"), "utf8")).toBe("legacy jobs");
  });
  it("프로세스 모듈을 다시 읽어도 승인 상태를 보존하며 실행을 시작하지 않는다", async () => {
    const goal = createGoalRecord(project, plan());
    const approved = approveGoalPlan(project, goal.id, goal.revision, goal.planHash);
    vi.resetModules();
    const fresh = await import("../server/goal-store.mjs");
    expect(fresh.readGoalRecord(project, goal.id)).toEqual(approved);
    expect(approved.status).toBe("approved");
    expect(approved.attempts).toEqual([]);
  });
  it("다른 창의 낡은 수정·승인과 다른 계획 해시를 거부한다", () => {
    const goal = createGoalRecord(project, plan());
    const next = updateGoalDraft(project, goal.id, { ...plan(), title: "새 제목" }, goal.revision);
    expect(() => updateGoalDraft(project, goal.id, plan(), goal.revision)).toThrow(/다른 창/);
    expect(() => approveGoalPlan(project, goal.id, goal.revision, goal.planHash)).toThrow(/다른 창/);
    expect(() => approveGoalPlan(project, goal.id, next.revision, goal.planHash)).toThrow(/현재 목표/);
    expect(readGoalRecord(project, goal.id)).toEqual(next);
  });
  it("구형 목표의 해시를 보존하고 명시적으로 요구한 파일·테스트가 바뀔 때 재승인을 요구한다", () => {
    const old = createGoalRecord(project, plan());
    const empty = createGoalRecord(project, { ...plan(), expectedFiles: [], expectedTests: [] });
    expect(empty.planHash).toBe(old.planHash);
    expect(() => createGoalRecord(project, { ...plan(), expectedFiles: ["Other/file.cs"] })).toThrow(/승인한 범위/);
    const changed = updateGoalDraft(project, old.id, { ...plan(), expectedFiles: ["Assets/Scripts/Player.cs"], expectedTests: ["Demo.Stops"] }, old.revision);
    expect(changed.planHash).not.toBe(old.planHash);
    expect(() => approveGoalPlan(project, changed.id, changed.revision, old.planHash)).toThrow(/현재 목표/);
  });
  it("승인한 계획의 역할·한도 변경은 승인을 무효화한다", () => {
    const goal = createGoalRecord(project, plan());
    const approved = approveGoalPlan(project, goal.id, goal.revision, goal.planHash);
    const changed = updateGoalDraft(project, goal.id, { ...plan(), roles: { planner: "claude", implementer: "codex", reviewer: "claude" } }, approved.revision);
    expect(changed).toMatchObject({ status: "draft", approval: null, revision: 3 });
    expect(changed.events.map(item => item.type)).toEqual(["created", "plan_approved", "draft_updated"]);
  });
  it.each(["../outside", "C:\\Windows", "Assets/../outside", "Assets/*", "Assets/name:stream", "Assets/dir. "])("수정 범위 탈출 거부: %s", scope => {
    expect(() => createGoalRecord(project, { ...plan(), scope: [scope] })).toThrow();
  });
  it("잘못된 한도·없는 프로젝트·경로 조작을 거부한다", () => {
    expect(() => createGoalRecord(project, { ...plan(), limits: { maxAttempts: -1 } })).toThrow();
    expect(() => createGoalRecord("missing", plan())).toThrow();
    expect(() => createGoalRecord("../other", plan())).toThrow();
    expect(() => readGoalRecord(project, "../../file")).toThrow();
  });
  it("손상된 기록을 빈 목표로 덮어쓰지 않는다", () => {
    const goal = createGoalRecord(project, plan());
    const file = path.join(projectPath(), "goals", `${goal.id}.json`);
    fs.writeFileSync(file, "{broken");
    expect(() => readGoalRecord(project, goal.id)).toThrow(/원본을 보존/);
    expect(() => updateGoalDraft(project, goal.id, plan(), 1)).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("{broken");
  });
  it("저장 중 잠금을 시간 경과만으로 빼앗지 않는다", () => {
    createGoalRecord(project, plan());
    const lock = path.join(projectPath(), "goals", ".store.lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, createdAt: 0 }));
    expect(() => createGoalRecord(project, plan())).toThrow(/잠겨/);
    expect(fs.existsSync(lock)).toBe(true);
    expect(() => recoverGoalStoreLock(project, inspectGoalStoreLock(project)!.hash)).toThrow(/프로세스 종료/);
  });
  it("실제 종료된 저장 프로세스의 잠금만 명시적으로 복구한다", () => {
    createGoalRecord(project, plan());
    const child = spawnSync(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true, timeout: 5000 });
    expect(child.status).toBe(0);
    const lock = path.join(projectPath(), "goals", ".store.lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: child.pid, createdAt: Date.now() }));
    const inspected = inspectGoalStoreLock(project)!;
    expect(inspected.alive).toBe(false);
    expect(() => recoverGoalStoreLock(project, "wrong hash")).toThrow();
    recoverGoalStoreLock(project, inspected.hash);
    expect(inspectGoalStoreLock(project)).toBeNull();
    expect(createGoalRecord(project, plan()).status).toBe("draft");
  });
  it("프로젝트 폴더 연결을 통해 외부 경로에 기록하지 않는다", () => {
    const outside = path.join(temp, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "project.json"), "{}");
    fs.symlinkSync(outside, path.join(temp, "workspace", "projects", "linked"), "junction");
    expect(() => createGoalRecord("linked", plan())).toThrow(/실제 폴더/);
    expect(fs.existsSync(path.join(outside, "goals"))).toBe(false);
  });
  it("백업 복원본의 목표를 새 프로젝트에 연결하고 실행 승인과 잠금을 상속하지 않는다", () => {
    fs.writeFileSync(path.join(projectPath(), "project.json"), JSON.stringify({ name: "목표 검증" }));
    const goal = createGoalRecord(project, plan());
    approveGoalPlan(project, goal.id, goal.revision, goal.planHash);
    fs.writeFileSync(path.join(projectPath(), "goals", ".store.lock"), "live lock");
    const backup = createProjectBackup({ root: temp });
    const restored = restoreProjectBackup(backup.buffer, { root: temp });
    const copy = readGoalRecord(restored.imported[0].id, goal.id);
    expect(copy).toMatchObject({ status: "draft", approval: null, attempts: [], planHash: goal.planHash });
    expect(copy.events.at(-1)?.type).toBe("restored");
    expect(readGoalRecord(project, goal.id).status).toBe("approved");
    expect(fs.existsSync(path.join(temp, "workspace", "projects", restored.imported[0].id, "goals", ".store.lock"))).toBe(false);
  });
});
