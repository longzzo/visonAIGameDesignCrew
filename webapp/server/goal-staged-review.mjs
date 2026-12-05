import { runGoalAi } from "./goal-ai.mjs";
import { snapshotGoalWorkspace } from "./goal-workspace.mjs";
import { normalizeRequirements, normalizeQuality, reviewCriteria } from "./goal-review-contract.mjs";

/** 두 AI 호출 사이에도 파일·취소 상태를 확인하고 첫 단계 결과를 먼저 보존한다. */
export async function runStagedGoalReview(context, call = runGoalAi) {
  const { goal, task, evidence, signal, onReviewProgress } = context;
  const snapshot = snapshotGoalWorkspace(goal.plan);
  const assertCurrent = () => {
    signal?.throwIfAborted();
    if (snapshotGoalWorkspace(goal.plan).revision !== snapshot.revision || evidence?.revision !== snapshot.revision) throw new Error("검토 중 파일 버전이 변경되어 검토를 중지했습니다.");
  };
  assertCurrent();
  const requiredCriteria = reviewCriteria(goal, task);
  const requirements = normalizeRequirements(await call("review_requirements", { ...context, requiredCriteria }), requiredCriteria, snapshot, evidence);
  assertCurrent();
  const review = { protocol: "staged-v1", verdict: "changes_requested", summary: requirements.summary,
    binding: { workspaceRevision: snapshot.revision, runId: evidence.runId, requiredCriteria,
      reviewer: goal.plan.roles.reviewer, implementer: goal.plan.roles.implementer,
      independence: goal.plan.roles.reviewer === goal.plan.roles.implementer ? "same_provider" : "different_provider" },
    requirements, quality: { status: "not_run", summary: requirements.status === "passed" ? "요구사항 확인 이후 검토 예정" : "요구사항 미충족·미확인으로 실행하지 않음", findings: [] } };
  await onReviewProgress?.(structuredClone(review));
  assertCurrent();
  if (requirements.status !== "passed") return review;
  review.quality = normalizeQuality(await call("review_quality", { ...context, requiredCriteria, requirements }), snapshot);
  assertCurrent();
  review.verdict = review.quality.status === "passed" ? "accepted" : "changes_requested";
  review.summary = review.quality.summary;
  await onReviewProgress?.(structuredClone(review));
  assertCurrent();
  return review;
}
