import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGoalRecord, approveGoalPlan, readGoalRecord, reapproveGoalExecution, updateGoalExecution } from "../server/goal-store.mjs";
import { createGoalRunner } from "../server/goal-runner.mjs";
import { captureGoalReview, readGoalVisual, reviewGoalResult } from "../server/goal-review.mjs";
import { snapshotGoalWorkspace } from "../server/goal-workspace.mjs";
import { acquireWorkspaceLease, inspectWorkspaceLease } from "../server/workspace-lease.mjs";
import { buildGoalContext } from "../server/goal-context.mjs";

describe("최종 사용자 검토 (AI·Unity 모의, 저장·PNG 검증 실제)", () => {
  let temp: string, goal: any, runner: any;
  const file = () => path.join(temp, "Assets/Health.cs");
  const revision = () => snapshotGoalWorkspace(goal.plan).revision;
  const input = (extra = {}) => ({ decision: "accept", workspaceRevision: revision(), notes: "화면·조작과 완료 조건 확인", confirmed: true, played: true, ...extra });
  const capture = async () => ({ base64: createCanvas(8, 8).toBuffer("image/png").toString("base64"), instanceId: "mock-instance", capturedAt: Date.now(), source: "unity-coplay", view: "game_view", mode: "play" });
  beforeEach(async () => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-review-")); vi.stubEnv("VE_DATA_ROOT", temp);
    fs.mkdirSync(path.join(temp, "workspace/projects/test"), { recursive: true }); fs.writeFileSync(path.join(temp, "workspace/projects/test/project.json"), "{}");
    fs.mkdirSync(path.join(temp, "Assets")); fs.writeFileSync(file(), "original");
    const draft = createGoalRecord("test", { title: "검토", objective: "체력 검사", workdir: temp, scope: ["Assets/Health.cs"], acceptanceCriteria: ["음수 금지"], testPlan: ["체력 검사"], requiresHumanReview: true, requiresVisualEvidence: true });
    const approved = approveGoalPlan("test", draft.id, draft.revision, draft.planHash);
    runner = createGoalRunner({ preflight: async () => {}, plan: async () => [{ title: "수정", criteria: [0], scope: ["Assets/Health.cs"] }],
      implement: async () => ({ changes: [] }), review: async () => ({ verdict: "accepted", summary: "모의 리뷰" }),
      verify: async ({ snapshot }: any) => ({ source: "host", kind: "tests", coverage: "goal", runId: crypto.randomUUID(), revision: snapshot.revision,
        status: "passed", compileStatus: "passed", startedAt: Date.now(), finishedAt: Date.now(), tests: { total: 1, passed: 1, failed: 0, skipped: 0 }, summary: "모의 테스트" }) });
    await runner.start("test", approved.id, approved.revision); goal = await runner.wait("test", approved.id);
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });
  it("화면·조작 동의·검토 메모가 모두 있어야 완료하며 근거를 보존한다", async () => {
    expect(goal.status).toBe("needs_review");
    expect(() => reviewGoalResult("test", goal.id, goal.revision, input())).toThrow(/화면 증거/);
    goal = await captureGoalReview("test", goal.id, goal.revision, capture);
    const visualEvidenceId = goal.visualEvidence[0].id;
    expect(readGoalVisual(goal, visualEvidenceId).base64).toBeTruthy();
    expect(() => reviewGoalResult("test", goal.id, goal.revision, input({ visualEvidenceId, visualConfirmed: true, played: false }))).toThrow(/조작/);
    expect(() => reviewGoalResult("test", goal.id, goal.revision, input({ visualEvidenceId, visualConfirmed: true, notes: "" }))).toThrow(/메모/);
    const done = reviewGoalResult("test", goal.id, goal.revision, input({ visualEvidenceId, visualConfirmed: true }));
    expect(done.status).toBe("completed"); expect(done.userReviews?.[0].source).toBe("user"); expect(done.evidence).toEqual(goal.evidence);
  });
  it("기존 기록의 빈 AI 승인 설명으로 화면 캡처와 사용자 최종 확인을 우회하지 못한다", async () => {
    goal = updateGoalExecution("test", goal.id, goal.revision, current => { current.attempts.at(-1)!.review!.summary = "   "; });
    await expect(captureGoalReview("test", goal.id, goal.revision, capture)).rejects.toThrow(/호스트 테스트/);
    expect(() => reviewGoalResult("test", goal.id, goal.revision, input())).toThrow(/호스트 테스트/);
    expect(readGoalRecord("test", goal.id).status).toBe("needs_review");
    expect(inspectWorkspaceLease(temp)).toBeNull();
  });
  it("파일 변경·오래된 화면·변경된 기록으로 최종 승인을 우회하지 못한다", async () => {
    goal = await captureGoalReview("test", goal.id, goal.revision, capture);
    const oldRevision = revision(); fs.writeFileSync(file(), "edited after test");
    expect(() => reviewGoalResult("test", goal.id, goal.revision, input({ workspaceRevision: oldRevision }))).toThrow(/파일이 변경/);
    expect(() => reviewGoalResult("test", goal.id, goal.revision, input())).toThrow(/호스트 테스트/);
    expect(() => reviewGoalResult("test", goal.id, goal.revision - 1, input())).toThrow(/변경/);
  });
  it("캡처 도중 코드 변경·잘못된 이미지·이전 캡처 시점을 거부한다", async () => {
    await expect(captureGoalReview("test", goal.id, goal.revision, async () => ({ ...await capture(), base64: "not-image" }))).rejects.toThrow(/PNG/);
    await expect(captureGoalReview("test", goal.id, goal.revision, async () => ({ ...await capture(), capturedAt: 0 }))).rejects.toThrow(/시점/);
    await expect(captureGoalReview("test", goal.id, goal.revision, async () => { fs.writeFileSync(file(), "new"); return capture(); })).rejects.toThrow(/호스트 테스트|변경/);
    expect(readGoalRecord("test", goal.id).visualEvidence).toBeUndefined(); expect(inspectWorkspaceLease(temp)).toBeNull();
  });
  it("다른 실행 중에는 캡처·최종 확인 모두 잠금을 존중한다", async () => {
    const lease = acquireWorkspaceLease(temp, { test: true });
    try {
      await expect(captureGoalReview("test", goal.id, goal.revision, capture)).rejects.toThrow(/잠금/);
      expect(() => reviewGoalResult("test", goal.id, goal.revision, input())).toThrow(/잠금/);
    } finally { lease.release(); }
  });
  it("수정 요청은 이력을 보존하고 자동 재실행 없이 재승인을 요구하며 AI에 사유를 전달한다", async () => {
    const requested = reviewGoalResult("test", goal.id, goal.revision, input({ decision: "request_changes", notes: "체력바 색 대비를 높여 주세요" }));
    expect(requested.status).toBe("paused"); expect(requested.approval).toBeNull(); expect(requested.attempts).toEqual(goal.attempts);
    expect(buildGoalContext(requested).text).toContain("체력바 색 대비");
    await expect(runner.start("test", goal.id, requested.revision)).rejects.toThrow(/승인/);
    expect(reapproveGoalExecution("test", goal.id, requested.revision, requested.planHash, revision()).status).toBe("approved");
  });
  it("저장한 이미지가 변조되면 화면 확인과 최종 승인을 차단한다", async () => {
    goal = await captureGoalReview("test", goal.id, goal.revision, capture);
    const visual = goal.visualEvidence[0]; const artifact = goal.artifacts.find((item: any) => item.id === visual.artifactId);
    const target = path.join(temp, "workspace/projects/test/goals", artifact.relativePath);
    const content = JSON.parse(fs.readFileSync(target, "utf8")); content.base64 = "dGFtcGVyZWQ="; fs.writeFileSync(target, JSON.stringify(content));
    expect(() => readGoalVisual(goal, visual.id)).toThrow(/손상/);
    expect(() => reviewGoalResult("test", goal.id, goal.revision, input({ visualEvidenceId: visual.id, visualConfirmed: true }))).toThrow(/손상/);
  });
  it("PNG가 같아도 캡처 버전이나 연결된 작업이 다르면 최종 승인할 수 없다", async () => {
    goal = await captureGoalReview("test", goal.id, goal.revision, capture);
    const visual = goal.visualEvidence[0];
    const decision = input({ visualEvidenceId: visual.id, visualConfirmed: true });
    const artifact = goal.artifacts.find((item: any) => item.id === visual.artifactId);
    const target = path.join(temp, "workspace/projects/test/goals", artifact.relativePath);
    const original = fs.readFileSync(target, "utf8");
    fs.writeFileSync(target, JSON.stringify({ ...JSON.parse(original), workspaceRevision: "earlier" }));
    expect(() => reviewGoalResult("test", goal.id, goal.revision, decision)).toThrow(/손상/);
    fs.writeFileSync(target, original);
    goal = updateGoalExecution("test", goal.id, goal.revision, current => {
      current.artifacts.find(item => item.id === artifact.id)!.taskId = "other-task";
    });
    expect(() => reviewGoalResult("test", goal.id, goal.revision, decision)).toThrow(/이번 작업/);
    expect(readGoalRecord("test", goal.id).status).toBe("needs_review");
  });
});
