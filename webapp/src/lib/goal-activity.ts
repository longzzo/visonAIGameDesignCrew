import type { GoalSummary } from "../../server/goal-report.mjs";

export function goalTransitions(previous: Map<string, GoalSummary>, current: GoalSummary[]): GoalSummary[] {
  const changes: GoalSummary[] = [];
  for (const goal of current) {
    const key = `${goal.project}/${goal.id}`, before = previous.get(key);
    if (before && goal.revision <= before.revision) continue;
    if (before && before.status !== goal.status && ["completed", "needs_review", "paused", "interrupted", "canceled"].includes(goal.status)) changes.push(goal);
    previous.set(key, goal);
  }
  return changes;
}
export function openGoalResult(project: string, id: string) {
  window.dispatchEvent(new CustomEvent("ve:open-goal", { detail: { project, id } }));
}
