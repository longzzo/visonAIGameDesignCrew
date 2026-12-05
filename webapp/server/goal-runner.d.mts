import type { GoalRecord, GoalTask, GoalVerification, GoalReview } from "./goal-store.mjs";
import type { WorkspaceSnapshot, GoalChange } from "./goal-workspace.mjs";
export interface GoalAdapters {
  preflight(context: { goal: GoalRecord; signal: AbortSignal }): Promise<void | { models: { codex: string; claude: string } }>;
  plan(context: { goal: GoalRecord; signal: AbortSignal }): Promise<{ title: string; criteria: number[]; scope: string[] }[]>;
  implement(context: { goal: GoalRecord; task: GoalTask; snapshot: WorkspaceSnapshot; signal: AbortSignal }): Promise<{ changes: GoalChange[]; claimedTests?: string[] }>;
  verify(context: { goal: GoalRecord; task: GoalTask; attemptId: string; snapshot: WorkspaceSnapshot; signal: AbortSignal }): Promise<GoalVerification>;
  review(context: { goal: GoalRecord; task: GoalTask; evidence: GoalVerification; signal: AbortSignal; onReviewProgress?: (review: GoalReview) => void }): Promise<GoalReview>;
  reconcile?(context: { goal: GoalRecord }): Promise<{ idle: boolean }>;
}
export function verificationPassed(evidence: unknown, revision: string, startedAfter?: number): boolean;
export function reviewPassed(review: unknown, context?: { mode?: "basic" | "staged-v1"; revision?: string; runId?: string; criteria?: number[] }): boolean;
export function createGoalRunner(adapters: GoalAdapters): {
  start(project: string, id: string, expectedRevision: number, options?: { acknowledgeUnknownOutcome?: boolean }): Promise<GoalRecord>;
  stop(project: string, id: string, action?: "pause" | "cancel"): GoalRecord;
  recover(project: string, id: string, expectedRevision: number): Promise<GoalRecord>;
  isActive(project: string, id: string): boolean;
  wait(project: string, id: string): Promise<GoalRecord>;
};
