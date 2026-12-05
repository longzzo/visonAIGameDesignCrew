import type { GoalRecord } from "./goal-store.mjs";
export function auditedProof(goal: Pick<GoalRecord, "evidence">, attempt: GoalRecord["attempts"][number] | undefined, audit: GoalRecord["supervisor"]): GoalRecord["evidence"][number] | undefined;
export function goalTaskProgress(goal: Pick<GoalRecord, "tasks" | "attempts" | "evidence" | "supervisor">): { verifiedIds: string[]; label: string };
export const goalStatusLabels: Record<GoalRecord["status"], string>;
export interface GoalSummary {
  id: string; project: string; revision: number; title: string; status: GoalRecord["status"]; updatedAt: number; stopReason: string | null;
  tasks: number; completedTasks: number; attempts: number; changedFiles: number; evidence: number; artifacts: number;
}
export function summarizeGoal(goal: GoalRecord): GoalSummary;
export function buildGoalReport(goal: GoalRecord): { summary: GoalSummary; supervisor: NonNullable<GoalRecord["supervisor"]> | null; filename: string; markdown: string };
