import { createGoalRunner } from "./goal-runner.mjs";
import { goalAiPreflight, runGoalAi } from "./goal-ai.mjs";
import { goalUnityPreflight, verifyGoalUnity } from "./goal-unity.mjs";
import { runStagedGoalReview } from "./goal-staged-review.mjs";

export const goalRunner = createGoalRunner({
  async preflight({ goal, signal }) {
    signal.throwIfAborted();
    await goalUnityPreflight(goal); // 연결 미준비 시 구독 추론을 시작하지 않는다.
    const runtime = await goalAiPreflight(goal);
    signal.throwIfAborted();
    return runtime;
  },
  async plan(context) { return (await runGoalAi("plan", context)).tasks; },
  implement: context => runGoalAi("implement", context),
  verify: verifyGoalUnity,
  review: context => context.goal.plan.reviewMode === "staged-v1" ? runStagedGoalReview(context) : runGoalAi("review", context),
  async reconcile({ goal }) { await goalUnityPreflight(goal); return { idle: true }; },
});
