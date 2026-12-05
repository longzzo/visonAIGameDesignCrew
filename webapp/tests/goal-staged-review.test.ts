import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGoalRecord, approveGoalPlan, readGoalRecord, updateGoalDraft } from "../server/goal-store.mjs";
import { createGoalRunner, reviewPassed } from "../server/goal-runner.mjs";
import { runStagedGoalReview } from "../server/goal-staged-review.mjs";
import { buildGoalReport } from "../server/goal-report.mjs";
import { goalPrompt } from "../server/goal-ai.mjs";

describe("요구사항 → 코드 품질 검토 (AI/Unity 모의, 상태 저장과 파일 검사 실제)", () => {
  let temp: string;
  const file = () => path.join(temp, "source/Assets/Player.cs");
  const plan = (extra = {}) => ({ title: "정지 수정", objective: "해제하면 정지", workdir: path.join(temp, "source"), scope: ["Assets/Player.cs"],
    acceptanceCriteria: ["해제하면 정지"], testPlan: ["정지 검사"], reviewMode: "staged-v1", limits: { maxAttempts: 1 }, ...extra });
  const create = (extra = {}) => { const goal = createGoalRecord("test", plan(extra)); return approveGoalPlan("test", goal.id, goal.revision, goal.planHash); };
  const requirements = (context: any) => ({ summary: "조건별 검사", criteria: context.requiredCriteria.map((criterion: number) => ({
    criterion, status: "met", reason: "관련 코드와 호스트 검사 확인", files: ["Assets/Player.cs"], testRunIds: [context.evidence.runId] })) });
  const quality = () => ({ verdict: "accepted", summary: "추가 결함 없음", findings: [] });
  const ai = () => vi.fn(async (stage: string, context: any): Promise<any> => stage === "review_requirements" ? requirements(context) : quality());
  const adapters = (call: any) => ({
    preflight: async () => {}, plan: async () => [{ title: "수정", criteria: [0], scope: ["Assets/Player.cs"] }],
    implement: async () => ({ changes: [] }),
    verify: async ({ snapshot }: any) => ({ source: "host", kind: "tests", coverage: "goal", status: "passed", compileStatus: "passed",
      revision: snapshot.revision, runId: crypto.randomUUID(), startedAt: Date.now(), finishedAt: Date.now(), tests: { total: 1, passed: 1, failed: 0, skipped: 0 }, summary: "모의 검사" }),
    review: (context: any) => runStagedGoalReview(context, call),
  });
  const run = async (call: any, extra = {}, customize = (mock: any) => {}) => {
    const goal = create(extra), mock = adapters(call); customize(mock);
    const runner = createGoalRunner(mock as any);
    await runner.start("test", goal.id, goal.revision);
    return runner.wait("test", goal.id);
  };
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-staged-review-"));
    fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), "stop on release");
    fs.mkdirSync(path.join(temp, "workspace/projects/test"), { recursive: true });
    fs.writeFileSync(path.join(temp, "workspace/projects/test/project.json"), "{}");
    vi.stubEnv("VE_DATA_ROOT", temp);
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });

  it("단계 순서·참조 해시·제공자 독립성·보고서를 보존하고 마지막에 완료한다", async () => {
    const call = ai(); const result = await run(call, { roles: { planner: "claude", implementer: "codex", reviewer: "claude" } });
    expect(result.status).toBe("completed");
    expect(call.mock.calls.map(args => args[0])).toEqual(["review_requirements", "review_quality"]);
    const review = result.attempts[0].review!;
    expect(review.binding).toMatchObject({ workspaceRevision: result.checkpoint?.revision, runId: result.evidence[0].runId, independence: "different_provider" });
    expect(review.requirements!.criteria[0].files[0].sha256).toBe(crypto.createHash("sha256").update("stop on release").digest("hex"));
    expect(readGoalRecord("test", result.id)).toEqual(result);
    const report = buildGoalReport(result).markdown;
    expect(report).toContain("작업 완료 기록 1/1개 (100%) · 완료 당시 감독·테스트 확인 1/1개 (100%)");
    const missing = buildGoalReport({ ...result, evidence: [] }).markdown;
    expect(missing).toContain("작업 완료 기록 1/1개 (100%) · 완료 당시 감독·테스트 확인 0/1개 (0%)");
    const stale = buildGoalReport({ ...result, evidence: result.evidence.map(entry => ({ ...entry, revision: "old" })) }).markdown;
    expect(stale).toContain("완료 당시 감독·테스트 확인 0/1개 (0%)");
    expect(report).toContain("조건 1"); expect(report).toContain("충족 의견"); expect(report).toContain("의미상 충족을 자동 증명하지 않습니다");
    expect(result.events.filter(item => item.type === "review_stage")).toHaveLength(2);
    expect(reviewPassed(review, { mode: "staged-v1", revision: result.checkpoint?.revision, runId: "other", criteria: [0] })).toBe(false);
  });
  it.each(["unmet", "unknown"])("조건 %s이면 두 번째 호출을 생략하고 완료하지 않는다", async status => {
    const call = ai(); call.mockImplementation(async (_stage, context) => { const raw = requirements(context); raw.criteria[0].status = status; return raw; });
    const result = await run(call);
    expect(result.status).toBe("paused"); expect(call).toHaveBeenCalledTimes(1);
    expect(result.attempts[0].review?.quality?.status).toBe("not_run");
  });
  it.each(["누락", "중복", "번호", "근거 없음", "다른 파일", "다른 테스트"])("요구사항 %s은 품질 호출 전에 차단한다", async defect => {
    const call = ai(); call.mockImplementation(async (_stage, context) => {
      const raw = requirements(context);
      if (defect === "누락") raw.criteria = [];
      if (defect === "중복") raw.criteria.push(raw.criteria[0]);
      if (defect === "번호") raw.criteria[0].criterion = 99;
      if (defect === "근거 없음") { raw.criteria[0].files = []; raw.criteria[0].testRunIds = []; }
      if (defect === "다른 파일") raw.criteria[0].files = ["../private.txt"];
      if (defect === "다른 테스트") raw.criteria[0].testRunIds = ["invented-run"];
      return raw;
    });
    const result = await run(call);
    expect(result.status).toBe("paused"); expect(call).toHaveBeenCalledTimes(1);
    expect(result.attempts[0].status).toBe("interrupted");
  });
  it("품질 검토 응답 유실에도 앞선 요구사항 결과가 저장된다", async () => {
    const call = ai(); call.mockImplementation(async (stage, context) => {
      if (stage === "review_quality") {
        expect(readGoalRecord("test", context.goal.id).attempts[0].review?.requirements?.status).toBe("passed");
        throw new Error("응답 유실");
      }
      return requirements(context);
    });
    const result = await run(call);
    expect(result.status).toBe("paused"); expect(result.stopReason).toContain("응답 유실");
    expect(result.attempts[0].review?.quality?.status).toBe("not_run");
  });
  it("accepted 응답에 차단 지적이 있으면 의견을 보존하고 수정 필요로 판정한다", async () => {
    const call = ai(); call.mockImplementation(async (stage, context) => stage === "review_requirements" ? requirements(context) : {
      verdict: "accepted", summary: "예외 경로 문제", findings: [{ severity: "blocking", reason: "입력 연결 해제 처리 누락", files: ["Assets/Player.cs"] }] });
    const result = await run(call);
    expect(result.status).toBe("paused"); expect(result.attempts[0].review?.verdict).toBe("changes_requested");
    expect(buildGoalReport(result).markdown).toContain("차단 지적");
  });
  it("검토 중 파일이 바뀌면 품질 호출과 완료를 차단한다", async () => {
    const call = ai(); call.mockImplementation(async (_stage, context) => { fs.writeFileSync(file(), "external edit"); return requirements(context); });
    const result = await run(call);
    expect(result.status).toBe("paused"); expect(result.stopReason).toContain("파일 버전"); expect(call).toHaveBeenCalledTimes(1);
  });
  it("마지막 작업에서는 앞선 작업의 완료 조건도 현재 버전에서 다시 검토한다", async () => {
    const call = ai(); const result = await run(call, { acceptanceCriteria: ["정지", "재입력 이동"], limits: { maxAttempts: 2 } }, mock => {
      mock.plan = async () => [{ title: "정지", criteria: [0], scope: ["Assets/Player.cs"] }, { title: "재입력", criteria: [1], scope: ["Assets/Player.cs"] }];
    });
    expect(result.status).toBe("completed");
    expect(call.mock.calls.filter(args => args[0] === "review_requirements").map(args => args[1].requiredCriteria)).toEqual([[0], [0, 1]]);
  });
  it("두 단계 승인 목표에 기존 단순 accepted 응답을 주입해도 완료하지 않는다", async () => {
    const result = await run(ai(), {}, mock => { mock.review = async () => ({ verdict: "accepted", summary: "우회 주장" }); });
    expect(result.status).toBe("paused"); expect(result.attempts[0].status).toBe("failed");
  });
  it("기존 계획 해시는 보존하고 검토 방식 변경에는 새 승인이 필요하다", () => {
    const legacy = createGoalRecord("test", plan({ reviewMode: undefined }));
    expect(legacy.plan).not.toHaveProperty("reviewMode"); expect(readGoalRecord("test", legacy.id).planHash).toBe(legacy.planHash);
    const approved = approveGoalPlan("test", legacy.id, legacy.revision, legacy.planHash);
    const updated = updateGoalDraft("test", legacy.id, { ...approved.plan, reviewMode: "staged-v1" }, approved.revision);
    expect(updated.approval).toBeNull(); expect(updated.planHash).not.toBe(legacy.planHash);
  });
  it("역할별 검토 프롬프트는 조건 번호와 앞선 AI 의견을 구분한다", () => {
    const goal = create();
    const prompt = goalPrompt("review_requirements", goal, { criteria: [0] }, { runId: "host-test" }, { requiredCriteria: [0] });
    expect(prompt).toContain("추측을 하지 마라"); expect(prompt).toContain('"requiredCriteria":[0]');
    expect(goalPrompt("review_quality", goal)).toContain("사실로 확정하지 마라");
  });
});
