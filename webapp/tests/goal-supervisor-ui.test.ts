import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { GoalRecord } from "../server/goal-store.mjs";
import { GoalSupervisorEvidence } from "../src/components/GoalSupervisorEvidence";

const audit = {
  status: "hold" as const, checkedAt: 1000, workspaceRevision: "revision-current",
  taskId: "task-2", attemptId: "attempt-2", findings: [
    { state: "contradicted" as const, code: "deliverable_missing", subject: "Assets/Player.cs", detail: "필수 파일이 없습니다." },
    { state: "unverified" as const, code: "test_missing", subject: "Game.Tests.Stops", detail: "지정한 테스트의 실행 근거가 없습니다." },
  ],
};
const currentProof: GoalRecord["evidence"][number] = {
  id: "proof-2", taskId: audit.taskId, attemptId: audit.attemptId, accepted: false,
  source: "host", kind: "tests", coverage: "goal", status: "not_run", compileStatus: "unknown",
  runId: "current-test-run", revision: "revision-current", startedAt: 11, finishedAt: 12,
  tests: { total: 1, passed: 0, failed: 0, skipped: 1 }, summary: "현재 시도",
};
const goal = {
  tasks: [], artifacts: [], evidence: [
    currentProof, { ...currentProof, id: "proof-1", attemptId: "attempt-1", runId: "unrelated-run" },
    { ...currentProof, id: "other-proof", runId: "unlinked-run" },
  ],
  attempts: [{ id: audit.attemptId, taskId: audit.taskId, status: "failed" as const, provider: "claude" as const,
    startedAt: 10, beforeRevision: "before", evidenceIds: [currentProof.id], artifactIds: [] }],
};
const render = (saved: GoalRecord["supervisor"] | null) => renderToStaticMarkup(createElement(
  GoalSupervisorEvidence, { goal, audit: saved, onOpenArtifact: () => {}, busy: false },
));

describe("목표 결과의 감독 기록", () => {
  it("이전 목표에 감독 기록이 없으면 통과로 표시하지 않는다", () => {
    const html = render(null);
    expect(html).toContain("감독 기록 없음");
    expect(html).not.toContain("감독 검사 통과");
    expect(html).not.toContain("current-test-run");
  });

  it("보류 사유, 파일 버전, 해당 작업·시도의 실제 테스트 근거만 보여준다", () => {
    const html = render(audit);
    for (const text of ["완료 보류", "Assets/Player.cs", "Game.Tests.Stops", "테스트 미실행", "current-test-run", "revision-current"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("unrelated-run");
    expect(html).not.toContain("unlinked-run");
  });

  it("같은 시도의 재검증이 추가돼도 과거 판정에 붙은 실행을 유지한다", () => {
    const rerun = { ...currentProof, id: "rerun", runId: "later-run", status: "passed" as const, finishedAt: audit.checkedAt + 1 };
    const updated = { ...goal, evidence: [...goal.evidence, rerun],
      attempts: [{ ...goal.attempts[0], evidenceIds: [currentProof.id, rerun.id] }] };
    for (const evidenceId of [currentProof.id, null, undefined, "missing"]) {
      const html = renderToStaticMarkup(createElement(GoalSupervisorEvidence,
        { goal: updated, audit: { ...audit, evidenceId }, onOpenArtifact: () => {}, busy: false }));
      expect(html).not.toContain("later-run");
      expect(html.includes("current-test-run")).toBe(evidenceId === currentProof.id || evidenceId === undefined);
    }
  });

  it("호스트가 통과 판정을 저장하면 감독 검사 통과로 표시한다", () => {
    const html = render({ ...audit, status: "passed", findings: [] });
    expect(html).toContain("감독 검사 통과");
    expect(html).not.toContain("완료 보류");
  });
});
