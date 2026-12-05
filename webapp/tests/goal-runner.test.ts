import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { goalAttemptDirectory, approveGoalPlan, createGoalRecord, readGoalRecord, updateGoalExecution, reapproveGoalExecution, updateGoalDraft } from "../server/goal-store.mjs";
import { createGoalRunner, verificationPassed } from "../server/goal-runner.mjs";
import { auditGoalAttempt } from "../server/goal-supervisor.mjs";
import { snapshotGoalWorkspace } from "../server/goal-workspace.mjs";
import { buildGoalReport } from "../server/goal-report.mjs";
import { inspectWorkspaceLease } from "../server/workspace-lease.mjs";

describe("서버 목표 반복 실행 (AI·검증 어댑터 모의, 파일 적용 실제)", () => {
  let temp: string, workdir: string;
  const project = "runner-test";
  const file = () => path.join(workdir, "Assets/Player.cs");
  const plan = () => ({ title: "이동 수정", objective: "입력 해제 후 멈춘다", workdir,
    scope: ["Assets/Player.cs"], acceptanceCriteria: ["입력 해제 후 정지"], testPlan: ["전체 Unity 테스트"] });
  const create = (extra = {}) => {
    const record = createGoalRecord(project, { ...plan(), ...extra });
    return approveGoalPlan(project, record.id, record.revision, record.planHash);
  };
  const evidence = (revision: string, passed = true) => ({ source: "host", kind: "tests", coverage: "goal", runId: crypto.randomUUID(), status: passed ? "passed" : "failed", compileStatus: "passed", revision,
    startedAt: Date.now(), finishedAt: Date.now(), tests: { total: 1, passed: passed ? 1 : 0, failed: passed ? 0 : 1, skipped: 0 }, summary: passed ? "검증 통과" : "이동 테스트 실패" });
  const adapters = () => ({
    reconcile: vi.fn(async () => ({ idle: true })),
    preflight: vi.fn(async () => {}),
    plan: vi.fn(async () => [{ title: "정지 수정", criteria: [0], scope: ["Assets/Player.cs"] }]),
    implement: vi.fn(async ({ snapshot }: any) => ({ changes: [{ operation: "write", path: "Assets/Player.cs", beforeHash: snapshot.files[0].sha256, content: "fixed" }] })),
    verify: vi.fn(async ({ snapshot }: any) => evidence(snapshot.revision)),
    review: vi.fn(async () => ({ verdict: "accepted", summary: "변경 코드 확인" })),
  });
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-runner-"));
    workdir = path.join(temp, "source");
    fs.mkdirSync(path.join(workdir, "Assets"), { recursive: true });
    fs.writeFileSync(file(), "old");
    const projectDir = path.join(temp, "workspace/projects", project);
    fs.mkdirSync(projectDir, { recursive: true }); fs.writeFileSync(path.join(projectDir, "project.json"), "{}");
    vi.stubEnv("VE_DATA_ROOT", temp);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
  it("팀원 수정으로 적용이 중단되면 해당 시도의 변경 기록을 보고서에서 다시 연다", async () => {
    const goal = create(), mock = adapters(), runner = createGoalRunner(mock);
    const rename = fs.renameSync;
    const hook = vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
      rename(source, target);
      if (target === file()) fs.writeFileSync(file(), "artist edit");
    });
    try {
      await runner.start(project, goal.id, goal.revision);
      await runner.wait(project, goal.id);
    } finally { hook.mockRestore(); }
    const saved = readGoalRecord(project, goal.id);
    const attempt = saved.attempts[0];
    expect(attempt.status).toBe("interrupted");
    expect(attempt.afterRevision).toBeUndefined();
    expect(saved.checkpoint.revision).toBe(attempt.beforeRevision);
    expect(mock.verify).not.toHaveBeenCalled();
    expect(mock.review).not.toHaveBeenCalled();
    expect(fs.readFileSync(file(), "utf8")).toBe("artist edit");
    const [artifact] = saved.artifacts;
    expect(attempt.artifactIds).toEqual([artifact.id]);
    expect(artifact.relativePath).toBe(`${goal.id}/${attempt.id}/changes.json`);
    const bytes = fs.readFileSync(path.join(goalAttemptDirectory(project, goal.id, attempt.id), "changes.json"));
    expect(artifact.sha256).toBe(crypto.createHash("sha256").update(bytes).digest("hex"));
    expect(JSON.parse(bytes.toString()).status).toBe("interrupted");
    const report = buildGoalReport(saved);
    expect(report.summary).toMatchObject({ changedFiles: 1, completedTasks: 0, evidence: 0, artifacts: 1 });
    expect(report.markdown).toContain("최종 파일 버전은 확정되지 않았습니다");
    const { goalApiPlugin } = await import("../server/goal-api.mjs");
    const { default: connect } = await import("connect");
    const http = await import("node:http");
    const middlewares = connect();
    goalApiPlugin({}).configureServer({ middlewares });
    const server = http.createServer(middlewares);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const port = (server.address() as { port: number }).port;
      const response = await fetch(`http://127.0.0.1:${port}/api/goals?project=${project}&id=${goal.id}&artifact=${artifact.id}`);
      expect(response.status).toBe(200);
      const opened = await response.json();
      expect(opened.integrity).toBe("verified");
      expect(opened.content).toBe(bytes.toString("utf8"));
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("재감사에서 저장된 승인 표시와 불일치하는 실행 근거를 보류한다", async () => {
    const goal = create(), runner = createGoalRunner(adapters());
    await runner.start(project, goal.id, goal.revision);
    const done = await runner.wait(project, goal.id);
    const attempt = done.attempts[0], snapshot = snapshotGoalWorkspace(done.plan);
    expect(auditGoalAttempt(done, attempt, snapshot).status).toBe("passed");
    for (const change of [
      { finishedAt: null }, { startedAt: Date.now() + 60_000 }, { compileStatus: "unknown" },
      { tests: { passed: 0, total: 0, failed: 0, skipped: 0 } },
    ]) {
      const restored = { ...done, evidence: [{ ...done.evidence[0], ...change, accepted: true }] };
      const audit = auditGoalAttempt(restored, attempt, snapshot);
      expect(audit.status).toBe("hold");
      expect(audit.findings).toContainEqual(expect.objectContaining({ code: "proof_invalid" }));
    }
    fs.writeFileSync(file(), "another edit");
    const changed = auditGoalAttempt(done, attempt, snapshotGoalWorkspace(done.plan));
    expect(changed.findings).toContainEqual(expect.objectContaining({ code: "proof_stale" }));
  });
  it("전체 통과 진술을 호스트의 부분 실행과 대조하고 정확한 부분 통과 보고를 허용한다", async () => {
    const goal = create(), runner = createGoalRunner(adapters());
    await runner.start(project, goal.id, goal.revision);
    const done = await runner.wait(project, goal.id);
    const attempt = done.attempts[0], snapshot = snapshotGoalWorkspace(done.plan);
    const partial = { ...done, evidence: [{ ...done.evidence[0], tests: { total: 3, passed: 2, failed: 0, skipped: 1 } }] };
    for (const summary of ["모든 테스트가 통과했습니다.", "All tests passed."]) {
      const audit = auditGoalAttempt(partial, attempt, snapshot, { review: { ...attempt.review, summary } });
      expect(audit.status).toBe("hold");
      expect(audit.findings).toContainEqual(expect.objectContaining({ code: "all_tests_claim_conflict" }));
      expect(auditGoalAttempt(done, attempt, snapshot, { review: { ...attempt.review, summary } }).status).toBe("passed");
    }
    expect(auditGoalAttempt(partial, attempt, snapshot, { review: { ...attempt.review, summary: "통과 2건, 건너뜀 1건" } }).status).toBe("passed");
    const statusFor = (run: typeof partial, summary: string) => auditGoalAttempt(run, attempt, snapshot, { review: { ...attempt.review, summary } }).status;
    expect(statusFor(partial, "전체 테스트 2개 통과")).toBe("hold");
    expect(statusFor(partial, "전체 테스트 3개 통과")).toBe("hold");
    expect(statusFor(partial, "전체 테스트 2/3 통과")).toBe("passed");
    expect(statusFor(partial, "전체 테스트 2/3 모두 통과")).toBe("hold");
    expect(statusFor(partial, "전체 테스트 2/4 통과")).toBe("hold");
    expect(statusFor(partial, "전체 테스트 2/3 통과\n전체 테스트 3/3 통과")).toBe("hold");
    expect(statusFor(partial, "EditMode 전체 테스트 2개 통과")).toBe("hold");
    expect(statusFor(done, "- 전체 테스트 1건 통과했습니다.")).toBe("passed");
    expect(statusFor(done, "전체 테스트 7개 통과")).toBe("hold");
  });
  it("보고서 재대조 API가 파일 변경을 보류로 표시하고 과거 판정과 실행 횟수를 보존한다", async () => {
    const { goalApiPlugin } = await import("../server/goal-api.mjs");
    const { default: connect } = await import("connect");
    const http = await import("node:http");
    const mock = adapters(), runner = createGoalRunner(mock), goal = create();
    await runner.start(project, goal.id, goal.revision);
    const done = await runner.wait(project, goal.id);
    const middlewares = connect();
    let vault: string | null = path.join(temp, "vault");
    fs.mkdirSync(vault);
    goalApiPlugin({ resolveVault: () => vault }).configureServer({ middlewares });
    const server = http.createServer(middlewares);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const port = (server.address() as { port: number }).port;
      const check = (expectedRevision: number, saveToVault = false) => fetch(`http://127.0.0.1:${port}/api/goals?project=${project}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "recheck-supervisor", id: goal.id, expectedRevision, saveToVault }),
      });
      expect((await (await check(done.revision)).json()).audit.status).toBe("passed");
      const artifact = done.artifacts.find(item => item.kind === "change_journal")!;
      const journal = path.join(goalAttemptDirectory(project, goal.id, artifact.attemptId), "changes.json");
      const original = fs.readFileSync(journal);
      const open = () => fetch(`http://127.0.0.1:${port}/api/goals?project=${project}&id=${goal.id}&artifact=${artifact.id}`);
      const originalHash = crypto.createHash("sha256").update(original).digest("hex");
      expect(await (await open()).json()).toMatchObject({ content: original.toString("utf8"), integrity: "verified", currentSha256: originalHash });
      fs.writeFileSync(journal, '{"status":"edited"}');
      const altered = await open();
      expect(altered.status).toBe(409);
      const mismatch = await altered.json();
      expect(mismatch).toMatchObject({ integrity: "mismatch", recordedSha256: originalHash,
        currentSha256: crypto.createHash("sha256").update(fs.readFileSync(journal)).digest("hex") });
      expect(mismatch).not.toHaveProperty("content");
      fs.writeFileSync(journal, original);
      fs.writeFileSync(file(), "edited after verification");
      const current = (await (await check(done.revision)).json()).audit;
      expect(current.status).toBe("hold");
      expect(current.findings).toContainEqual(expect.objectContaining({ code: "proof_stale" }));
      expect(current.findings).toContainEqual(expect.objectContaining({ code: "file_hash_changed", subject: "Assets/Player.cs" }));
      expect(fs.readdirSync(vault)).toEqual([]);
      const latestNote = async () => (await fetch(`http://127.0.0.1:${port}/api/goals?project=${project}&id=${goal.id}&supervisorNote=latest`)).json();
      expect((await latestNote()).note).toBeNull();
      const saved = await (await check(done.revision, true)).json();
      expect(path.dirname(saved.notePath)).toBe(path.join(vault, "VisionEngine", project, "goals"));
      const note = fs.readFileSync(saved.notePath, "utf8");
      for (const value of ["판정 · 보류", "proof_stale", done.evidence[0].runId, current.workspaceRevision]) expect(note).toContain(value);
      expect((await latestNote()).note).toMatchObject({ content: note, unchanged: true, notePath: saved.notePath });
      fs.appendFileSync(saved.notePath, "팀 메모");
      expect((await latestNote()).note).toMatchObject({ content: note + "팀 메모", unchanged: false });
      vault = null;
      const disconnected = await (await check(done.revision, true)).json();
      expect(disconnected.audit.status).toBe("hold");
      expect(disconnected.noteError).toContain("볼트");
      expect(disconnected.downloadableNote.filename).toContain(goal.id + "-supervisor-");
      for (const value of ["판정 · 보류", "proof_stale", done.evidence[0].runId, disconnected.audit.workspaceRevision]) expect(disconnected.downloadableNote.content).toContain(value);
      expect(disconnected.notePath).toBeUndefined();
      expect((await check(done.revision - 1)).status).toBe(409);
      expect(readGoalRecord(project, goal.id)).toEqual(done);
      expect(mock.verify).toHaveBeenCalledTimes(1);
      updateGoalExecution(project, goal.id, done.revision, record => {
        delete record.artifacts.find(item => item.id === artifact.id)!.sha256;
      });
      expect(await (await open()).json()).toMatchObject({ integrity: "unverified", content: original.toString("utf8") });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
  it("구현 시도가 직접 쓰지 않은 승인 범위 파일도 추가·삭제·수정 경로를 구분한다", async () => {
    const other = path.join(workdir, "Assets/Z.cs");
    fs.writeFileSync(other, "existing");
    const goal = create({ scope: ["Assets"] }), runner = createGoalRunner(adapters());
    await runner.start(project, goal.id, goal.revision);
    const done = await runner.wait(project, goal.id);
    const audit = () => auditGoalAttempt(done, done.attempts[0], snapshotGoalWorkspace(done.plan));
    expect(audit().status).toBe("passed");
    fs.writeFileSync(other, "changed");
    expect(audit().findings).toContainEqual(expect.objectContaining({ code: "file_hash_changed", subject: "Assets/Z.cs" }));
    fs.unlinkSync(other);
    fs.writeFileSync(path.join(workdir, "Assets/New.cs"), "added");
    const findings = audit().findings;
    expect(findings).toContainEqual(expect.objectContaining({ code: "file_disappeared", subject: "Assets/Z.cs" }));
    expect(findings).toContainEqual(expect.objectContaining({ code: "file_appeared", subject: "Assets/New.cs" }));
  });
  it("테스트 실패 후 수정·재검증을 반복하고 증거와 변경 원본을 저장한다", async () => {
    const goal = create(); const mock = adapters();
    mock.verify.mockImplementationOnce(async ({ snapshot }: any) => evidence(snapshot.revision, false));
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("completed");
    expect(result.attempts.map((item: any) => item.status)).toEqual(["failed", "passed"]);
    expect(result.evidence).toHaveLength(2);
    expect(result.artifacts).toHaveLength(2);
    expect(fs.readFileSync(file(), "utf8")).toBe("fixed");
    expect(mock.review).toHaveBeenCalledTimes(1);
    expect(inspectWorkspaceLease(workdir)).toBeNull();
    expect(readGoalRecord(project, goal.id)).toEqual(result);
  });
  it.each([undefined, null, {}, { verdict: "accepted" }, { verdict: "accepted", summary: " \n\t" },
    { verdict: "accepted", summary: true }, { verdict: "accepted", summary: "x".repeat(8001) }])("호스트 테스트가 통과해도 잘못된 리뷰 응답 %#는 완료시키지 않는다", async review => {
    const goal = create({ limits: { maxAttempts: 1 } }); const mock = adapters();
    mock.review.mockResolvedValue(review as any);
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("paused");
    expect(result.evidence[0].accepted).toBe(true);
    expect(result.attempts[0].status).toBe("failed");
    expect(result.tasks[0].status).toBe("pending");
    expect(inspectWorkspaceLease(workdir)).toBeNull();
  });
  it("검토자가 통과라고 해도 호스트 테스트가 없으면 완료하지 않고 동일 오류 3회에서 중지한다", async () => {
    const goal = create(); const mock = adapters();
    mock.verify.mockImplementation(async ({ snapshot }: any) => ({ ...evidence(snapshot.revision), tests: { total: 0, passed: 0, failed: 0, skipped: 0 }, summary: "테스트 없음" }));
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("paused");
    expect(result.stopReason).toContain("3회 반복");
    expect(mock.implement).toHaveBeenCalledTimes(3);
    expect(mock.review).not.toHaveBeenCalled();
  });
  it("실행 한도를 집행하고 화면·사용자 확인은 자동 승인하지 않는다", async () => {
    const goal = create({ limits: { maxAttempts: 1 }, requiresHumanReview: true });
    const runner = createGoalRunner(adapters());
    await runner.start(project, goal.id, goal.revision);
    expect((await runner.wait(project, goal.id)).status).toBe("needs_review");
    const other = create({ limits: { maxAttempts: 1 } });
    const mock = adapters(); mock.verify.mockImplementation(async ({ snapshot }: any) => evidence(snapshot.revision, false));
    const second = createGoalRunner(mock);
    await second.start(project, other.id, other.revision);
    const result = await second.wait(project, other.id);
    expect(result.status).toBe("paused");
    expect(result.stopReason).toContain("시도 한도");
    await expect(second.start(project, other.id, result.revision)).rejects.toThrow(/한도/);
  });
  it("범위 밖 변경과 할당된 제공자의 한도 오류는 다른 AI로 교체하지 않고 보존·중지한다", async () => {
    const goal = create(); const mock = adapters();
    mock.implement.mockImplementation(async () => ({ changes: [{ operation: "write", path: "outside.cs", beforeHash: null, content: "bad" }] }));
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("paused");
    expect(fs.readFileSync(file(), "utf8")).toBe("old");
    expect(mock.verify).not.toHaveBeenCalled();
    expect(mock.implement).toHaveBeenCalledTimes(1);
    mock.implement.mockRejectedValueOnce(new Error("사용량 한도 도달"));
    await runner.start(project, goal.id, result.revision);
    const retried = await runner.wait(project, goal.id);
    expect(retried.stopReason).toContain("사용량 한도");
    expect(retried.attempts.every((item: any) => item.provider === "claude")).toBe(true);
  });
  it("다른 목표의 동시 쓰기를 차단하고 실제 어댑터 종료 전 잠금을 유지한다", async () => {
    const goal = create(), other = create(); const mock = adapters();
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    mock.implement.mockImplementation(async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); return { changes: [] }; });
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision); await started;
    await expect(runner.start(project, other.id, other.revision)).rejects.toThrow(/실행 잠금/);
    runner.stop(project, goal.id, "pause");
    expect(runner.isActive(project, goal.id)).toBe(true);
    expect(inspectWorkspaceLease(workdir)?.alive).toBe(true);
    release();
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("paused");
    expect(inspectWorkspaceLease(workdir)).toBeNull();
    expect(fs.readFileSync(file(), "utf8")).toBe("old");
  });
  it("재시작된 실행기는 자동 재개하지 않으며 외부 변경 후 재개를 거부한다", async () => {
    const goal = create(); const mock = adapters(); mock.implement.mockRejectedValueOnce(new Error("연결 끊김"));
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const stopped = await runner.wait(project, goal.id);
    const fresh = createGoalRunner(adapters());
    expect(fresh.isActive(project, goal.id)).toBe(false);
    expect(readGoalRecord(project, goal.id).status).toBe("paused");
    fs.writeFileSync(file(), "user change");
    await expect(fresh.start(project, goal.id, stopped.revision)).rejects.toThrow(/중단 이후 파일/);
  });
  it("테스트 후 파일 변경과 오래된 증거는 통과하지 않는다", async () => {
    const goal = create({ limits: { maxAttempts: 1 } }); const mock = adapters();
    mock.verify.mockImplementation(async ({ snapshot }: any) => { fs.writeFileSync(file(), "external edit"); return evidence(snapshot.revision); });
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("paused");
    expect(result.evidence[0].accepted).toBe(false);
    expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ state: "stale", code: "proof_stale" }));
    expect(verificationPassed(evidence("old"), snapshotGoalWorkspace(plan()).revision)).toBe(false);
    expect(verificationPassed({ ...evidence("v"), source: "ai" }, "v")).toBe(false);
  });
  it("호스트의 실제 자식 프로세스 검사 실패를 받아 다음 수정 뒤 재검증한다", async () => {
    const goal = create(); const mock = adapters();
    let attempt = 0;
    mock.implement.mockImplementation(async ({ snapshot }: any) => ({ changes: [{ operation: "write", path: "Assets/Player.cs", beforeHash: snapshot.files[0].sha256, content: ++attempt === 1 ? "still broken" : "fixed" }] }));
    mock.verify.mockImplementation(async ({ snapshot }: any) => {
      const startedAt = Date.now();
      const check = spawnSync(process.execPath, ["-e", 'const fs=require("node:fs"); process.exit(fs.readFileSync(process.argv[1],"utf8")==="fixed"?0:1)', file()], { encoding: "utf8", windowsHide: true, timeout: 5000 });
      return { ...evidence(snapshot.revision, check.status === 0), startedAt, finishedAt: Date.now(), summary: `실제 파일 검사 종료 코드: ${check.status}` };
    });
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("completed");
    expect(result.evidence.map((item: any) => item.accepted)).toEqual([false, true]);
    expect(result.attempts).toHaveLength(2);
    expect(result.supervisor?.status).toBe("passed");
    expect(result.supervisor?.evidenceId).toBe(result.evidence[1].id);
  });
  it("실행 중 파일이 바뀌면 호스트 통과 요약을 중단 사유로 쓰지 않고 검토와 재구현을 멈춘다", async () => {
    const goal = create({ limits: { maxAttempts: 1 } }), mock = adapters();
    mock.verify.mockImplementationOnce(async ({ snapshot }: any) => {
      fs.writeFileSync(file(), "팀원의 변경");
      return evidence(snapshot.revision);
    });
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("paused");
    expect(result.stopReason).toContain("검증 중 파일이 변경");
    expect(result.stopReason).toContain("Assets/Player.cs");
    expect(result.attempts[0].error).toBe(result.stopReason);
    expect(result.evidence[0]).toMatchObject({ status: "passed", accepted: false });
    expect(result.supervisor?.status).toBe("hold");
    expect(mock.review).not.toHaveBeenCalled();
    expect(mock.implement).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(file(), "utf8")).toBe("팀원의 변경");
  });
  it("집계만 있는 구형 호스트와 명명된 테스트의 통과 주장을 분리한다", async () => {
    const goal = create(), mock = adapters();
    mock.review.mockResolvedValue({ verdict: "accepted", summary: "Demo.Unrun 테스트를 통과했다." });
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("paused");
    expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ state: "unverified", subject: "Demo.Unrun" }));
    expect(mock.implement).toHaveBeenCalledTimes(1);
  });
  it("파일 적용 뒤 호스트 연결이 끊기면 미확인 테스트 주장을 저장한다", async () => {
    const goal = create(), mock = adapters();
    mock.implement.mockImplementationOnce(async () => ({ changes: [], claimedTests: ["Demo.Unrun"] }));
    mock.verify.mockRejectedValueOnce(new Error("호스트 연결 끊김"));
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("paused");
    expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ state: "unverified", code: "proof_missing" }));
    expect(result.supervisor?.evidenceId).toBeNull();
    expect(result.supervisor?.findings).toContainEqual(expect.objectContaining({ state: "unverified", subject: "Demo.Unrun" }));
    expect(result.evidence).toEqual([]);
  });
  it("시간 한도에 도달하면 진행 중 어댑터를 중단하고 상태를 남긴다", async () => {
    vi.useFakeTimers();
    const goal = create({ limits: { maxMinutes: 1 } }); const mock = adapters();
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    mock.implement.mockImplementation(async ({ signal }: any) => {
      entered();
      await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      return { changes: [] };
    });
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision); await started;
    await vi.advanceTimersByTimeAsync(60_001);
    const result = await runner.wait(project, goal.id);
    expect(result.status).toBe("paused");
    expect(result.stopReason).toContain("시간 한도");
    expect(result.elapsedMs).toBeGreaterThanOrEqual(60_000);
    expect(inspectWorkspaceLease(workdir)).toBeNull();
  });
  it("실제 종료된 소유 프로세스의 잠금을 복구하되 자동 실행하지 않는다", async () => {
    const goal = create();
    const moduleUrl = new URL("../server/workspace-lease.mjs", import.meta.url).href;
    const processResult = spawnSync(process.execPath, ["--input-type=module", "-e",
      'const mod=await import(process.argv[1]);const lease=mod.acquireWorkspaceLease(process.argv[2],{project:"runner-test"});process.stdout.write(JSON.stringify({pid:lease.pid,token:lease.token,startedAt:lease.startedAt}));', moduleUrl, workdir], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    expect(processResult.status).toBe(0);
    const owner = JSON.parse(processResult.stdout);
    const crashed = updateGoalExecution(project, goal.id, goal.revision, (record: any) => { record.status = "running"; record.execution = owner; });
    expect(inspectWorkspaceLease(workdir)?.alive).toBe(false);
    const mock = adapters();
    const fresh = createGoalRunner(mock);
    const recovered = await fresh.recover(project, goal.id, crashed.revision);
    expect(recovered.status).toBe("interrupted");
    expect(recovered.approval).toBeNull();
    expect(inspectWorkspaceLease(workdir)).toBeNull();
    expect(mock.implement).not.toHaveBeenCalled();
    await expect(fresh.start(project, goal.id, recovered.revision)).rejects.toThrow(/승인/);
    const approved = reapproveGoalExecution(project, goal.id, recovered.revision, recovered.planHash, recovered.recovery.workspaceRevision);
    await fresh.start(project, goal.id, approved.revision);
    const resumed = await fresh.wait(project, goal.id);
    expect(resumed.status, resumed.stopReason || JSON.stringify(resumed.supervisor)).toBe("completed");
  });
  it("살아 있는 실행이나 종료 미확인 외부 작업의 잠금을 복구하지 않는다", async () => {
    const goal = create();
    const running = updateGoalExecution(project, goal.id, goal.revision, (record: any) => { record.status = "running"; record.execution = { pid: process.pid }; });
    const runner = createGoalRunner(adapters());
    await expect(runner.recover(project, goal.id, running.revision)).rejects.toThrow(/살아/);
    const stopped = updateGoalExecution(project, goal.id, running.revision, (record: any) => { record.execution = null; record.status = "paused"; });
    const mock = adapters(); mock.reconcile.mockResolvedValue({ idle: false });
    await expect(createGoalRunner(mock).recover(project, goal.id, stopped.revision)).rejects.toThrow(/종료/);
  });
  it("실행 이력을 보존하면서 명시적으로 한도를 늘려 재승인할 수 있다", async () => {
    const goal = create({ limits: { maxAttempts: 1 } }); const mock = adapters();
    mock.verify.mockImplementationOnce(async ({ snapshot }: any) => evidence(snapshot.revision, false));
    const runner = createGoalRunner(mock);
    await runner.start(project, goal.id, goal.revision);
    const stopped = await runner.wait(project, goal.id);
    const revision = snapshotGoalWorkspace(plan()).revision;
    expect(() => reapproveGoalExecution(project, goal.id, stopped.revision, stopped.planHash, "stale")).toThrow(/파일이 변경/);
    const renewed = reapproveGoalExecution(project, goal.id, stopped.revision, stopped.planHash, revision, { maxAttempts: 2 });
    expect(renewed.attempts).toHaveLength(1);
    expect(() => updateGoalDraft(project, goal.id, plan(), renewed.revision)).toThrow(/실행 이력/);
    await runner.start(project, goal.id, renewed.revision);
    const done = await runner.wait(project, goal.id);
    expect(done.status).toBe("completed");
    expect(done.attempts).toHaveLength(2);
  });
});
