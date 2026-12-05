import { expect, it } from "vitest";
import { goalTransitions } from "../src/lib/goal-activity";
import type { GoalSummary } from "../server/goal-report.mjs";
const item = (status: GoalSummary["status"], revision: number, project = "one"): GoalSummary => ({ id: "goal-same", project, revision, status, title: "테스트", updatedAt: 1,
  stopReason: null, tasks: 1, completedTasks: status === "completed" ? 1 : 0, attempts: 1, changedFiles: 1, evidence: 1, artifacts: 1 });
it("앱을 열었을 때 오래된 완료를 새 알림으로 만들지 않는다", () => {
  const previous = new Map(); expect(goalTransitions(previous, [item("completed", 3)])).toEqual([]);
});
it("작업판 밖에서 관찰한 완료·중지·사용자 확인 전환을 구분하고 중복·오래된 응답을 무시한다", () => {
  const previous = new Map(); goalTransitions(previous, [item("approved", 1)]);
  expect(goalTransitions(previous, [item("needs_review", 3)])[0].status).toBe("needs_review");
  expect(goalTransitions(previous, [item("paused", 2)])).toEqual([]);
  expect(goalTransitions(previous, [item("completed", 3)])).toEqual([]);
  expect(goalTransitions(previous, [item("completed", 4)])[0].status).toBe("completed");
  expect(goalTransitions(previous, [item("completed", 4)])).toEqual([]);
});
it("프로젝트가 다르면 같은 목표 ID도 별도 관찰한다", () => {
  const previous = new Map(); goalTransitions(previous, [item("running", 1), item("running", 1, "two")]);
  expect(goalTransitions(previous, [item("paused", 2, "two")])[0].project).toBe("two");
  expect(goalTransitions(previous, [item("completed", 2)])[0].project).toBe("one");
});
