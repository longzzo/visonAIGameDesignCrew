import { describe, expect, it } from "vitest";
import { marked } from "marked";
import { buildGoalReport, summarizeGoal } from "../server/goal-report.mjs";
import type { GoalRecord } from "../server/goal-store.mjs";
const record = (): GoalRecord => ({ schemaVersion: 1, id: "goal-test", project: "test", revision: 3, createdAt: 1, updatedAt: 2, status: "paused",
  plan: { title: "이동 수정", objective: "정지 조건 구현", workdir: "C:/TEST_ONLY", acceptanceCriteria: ["입력 해제 시 정지"], scope: ["Assets/Player.cs"], testPlan: ["테스트"],
    roles: { planner: "codex", implementer: "claude", reviewer: "codex" }, limits: { maxAttempts: 10, maxMinutes: 30, repeatedErrorLimit: 3 }, requiresVisualEvidence: true, requiresHumanReview: true },
  planHash: "hash", approval: null, tasks: [{ id: "task-a", title: "이동", criteria: [0], scope: ["Assets/Player.cs"], status: "pending", evidenceIds: [] }],
  attempts: [], evidence: [], artifacts: [], events: [], stopReason: "컴파일 결과 확인 필요" });
describe("목표 결과 보고서", () => {
  it("검증 없는 완료 주장과 실제 증거 부재를 구분하며 입력을 바꾸지 않는다", () => {
    const goal = record(); goal.status = "completed"; const before = structuredClone(goal);
    const report = buildGoalReport(goal);
    expect(report.supervisor).toBeNull();
    expect(report.markdown).toContain("호스트 검증 증거가 없습니다");
    expect(report.markdown).toContain("사용자 최종 확인 기록 없음");
    expect(report.markdown).not.toContain("당시 실행기에서 수용");
    expect(report.filename).toBe("goal-test-r3-report.md"); expect(goal).toEqual(before);
  });
  it("변경 파일 수는 중복을 제외하고 실패·성공 증거와 리뷰 의견을 따로 남긴다", () => {
    const goal = record();
    goal.attempts = ["attempt-a", "attempt-b"].map((id, index) => ({ id, taskId: "task-a", provider: "claude", status: index ? "passed" : "failed", startedAt: 1, beforeRevision: "before", afterRevision: `after-${index}`,
      evidenceIds: [], artifactIds: [], changedFiles: [{ path: "Assets/Player.cs", content: "PRIVATE_SOURCE_NOT_FOR_REPORT" }] as any,
      review: { verdict: "accepted", summary: "AI 통과 주장" } }));
    goal.evidence = goal.attempts.map((attempt, index) => ({ id: `proof-${index}`, taskId: "task-a", attemptId: attempt.id, accepted: !!index, source: "host", kind: "tests", coverage: "goal", runId: `run-${index}`,
      status: index ? "passed" : "failed", compileStatus: "passed", revision: attempt.afterRevision!, startedAt: 1, finishedAt: 2, tests: { total: 6, passed: index ? 6 : 1, failed: index ? 0 : 5, skipped: 0 }, summary: index ? "수정 검사" : "실패 검사" }));
    goal.attempts[0].changedFiles!.push({ path: "Assets/Unchanged.cs", beforeHash: "a".repeat(64), afterHash: "a".repeat(64), applied: true, backup: "0.before" });
    const report = buildGoalReport(goal);
    expect(report.markdown).not.toContain("Unchanged");
    expect(report.summary.changedFiles).toBe(1); expect(report.summary.attempts).toBe(2);
    expect(report.markdown).toContain("실패 5"); expect(report.markdown).toContain("통과 6");
    expect(report.markdown).toContain("미수용·검증 미완료"); expect(report.markdown).toContain("AI 리뷰 의견");
    expect(report.markdown).toContain("after\\-0"); expect(report.markdown).not.toContain("PRIVATE_SOURCE_NOT_FOR_REPORT");
  });
  it("대화·AI 텍스트를 원격 이미지나 HTML로 렌더링하지 않는다", () => {
    const goal = record(); goal.plan.title = '![사진](https://example.test/track) <img src="https://example.test/tracker">';
    goal.plan.objective = "# 숨은 제목\n<script>bad()</script>";
    const html = marked.parse(buildGoalReport(goal).markdown) as string;
    expect(html).not.toMatch(/<img|<script|<a href="https:\/\/example/i);
    expect(html).toContain("사진");
  });
  it("관찰용 요약에는 코드·원문·작업 경로를 포함하지 않는다", () => {
    const goal = record(), summary = summarizeGoal(goal);
    expect(summary).toMatchObject({ id: goal.id, project: goal.project, status: "paused", stopReason: goal.stopReason });
    expect(summary).not.toHaveProperty("plan"); expect(summary).not.toHaveProperty("workdir"); expect(summary).not.toHaveProperty("markdown");
  });
});
