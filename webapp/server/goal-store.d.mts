export interface GoalPlan {
  title: string;
  objective: string;
  acceptanceCriteria: string[];
  scope: string[];
  testPlan: string[];
  expectedFiles?: string[];
  expectedTests?: string[];
  workdir: string;
  roles: { planner: "codex" | "claude"; implementer: "codex" | "claude"; reviewer: "codex" | "claude" };
  reviewMode?: "basic" | "staged-v1";
  limits: { maxAttempts: number; maxMinutes: number; repeatedErrorLimit: number };
  requiresVisualEvidence: boolean;
  requiresHumanReview: boolean;
  unity?: { modes: ("EditMode" | "PlayMode")[] };
  handoff?: import("./handoff-store.mjs").HandoffReference;
}
export interface GoalTask {
  id: string; title: string; criteria: number[]; scope: string[];
  status: "pending" | "running" | "completed"; evidenceIds: string[];
}
export interface GoalVerification {
  adapter?: "unity-coplay";
  source: "host"; kind: "tests"; coverage: "goal"; runId: string;
  status: "passed" | "failed" | "not_run"; compileStatus: "passed" | "failed" | "unknown";
  revision: string; startedAt: number; finishedAt: number;
  tests: { total: number; passed: number; failed: number; skipped: number };
  modeResults?: Array<{ mode: string; total: number; passed: number; failed: number; skipped: number;
    requiredCases: Array<{ name: string; state: string }> }>;
  summary: string;
}
export interface GoalReview {
  claimedTests?: string[];
  verdict: "accepted" | "changes_requested"; summary: string;
  protocol?: "staged-v1";
  binding?: { workspaceRevision: string; runId: string; requiredCriteria: number[]; reviewer: "claude" | "codex";
    implementer: "claude" | "codex"; independence: "same_provider" | "different_provider" };
  requirements?: { claimedTests?: string[]; status: "passed" | "failed"; summary: string; criteria: {
    criterion: number; status: "met" | "unmet" | "unknown"; reason: string; files: { path: string; sha256: string }[]; testRunIds: string[];
  }[] };
  quality?: { claimedTests?: string[]; status: "not_run" | "passed" | "failed"; summary: string; findings: { severity: "blocking" | "note"; reason: string; files: { path: string; sha256: string }[] }[] };
}
export interface GoalAttempt {
  claimedTests?: string[];
  supervisor?: GoalSupervisor;
  stopInfo?: GoalStopInfo;
  id: string; taskId: string; provider: "codex" | "claude";
  status: "implementing" | "verifying" | "passed" | "failed" | "interrupted";
  startedAt: number; finishedAt?: number; beforeRevision: string; afterRevision?: string; appliedAt?: number;
  evidenceIds: string[]; artifactIds: string[]; changedFiles?: import("./goal-workspace.mjs").AppliedChange[];
  error?: string | null; errorKey?: string | null; review?: GoalReview | null;
}
export interface GoalRecord {
  supervisor?: GoalSupervisor;
  stopInfo?: GoalStopInfo | null;
  interruptions?: GoalStopInfo[];
  schemaVersion: 1;
  id: string;
  project: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  status: "draft" | "approved" | "running" | "paused" | "interrupted" | "needs_review" | "completed" | "canceled";
  plan: GoalPlan;
  planHash: string;
  approval: { planHash: string; at: number; workspaceRevision?: string } | null;
  tasks: GoalTask[];
  attempts: GoalAttempt[];
  evidence: (GoalVerification & { id: string; taskId: string; attemptId: string; accepted: boolean })[];
  artifacts: { id: string; taskId: string; attemptId: string; kind: string; relativePath: string; createdAt: number; sha256?: string }[];
  elapsedMs?: number;
  stopReason?: string | null;
  retryFromAttempt?: number;
  checkpoint?: { revision: string; at: number };
  execution?: { pid: number; token: string; startedAt: number; roles: GoalPlan["roles"]; runtime?: { models: { codex: string; claude: string } } | null } | null;
  externalJobs?: { id: string; attemptId: string; server: string; jobId: string | null; mode: string; status: string; startedAt: number; updatedAt?: number; error?: string }[];
  recovery?: { at: number; workspaceRevision: string; previousCheckpoint?: { revision: string; at: number }; journals: { attemptId: string; status: string; changes: { path: string; state: string }[] }[] };
  events: { sequence: number; type: string; at: number; detail: string }[];
  visualEvidence?: { id: string; artifactId: string; workspaceRevision: string; capturedAt: number; sha256: string; width: number; height: number; instanceId: string; source: string; view: string; mode: string }[];
  userReviews?: { at: number; decision: "accept" | "request_changes"; notes: string; workspaceRevision: string; visualEvidenceId: string | null; confirmed: boolean; played: boolean; source: "user" }[];
}
export interface GoalSupervisor {
  status: "passed" | "hold"; checkedAt: number; workspaceRevision: string; taskId: string; attemptId: string; evidenceId?: string | null;
  findings: { state: "unverified" | "stale" | "contradicted"; code: string; subject: string; detail: string }[];
}
export interface GoalStopInfo {
  code: "usage_limit" | "rate_limit" | "authentication" | "model_unavailable" | "temporary" | "timeout" | "output_limit" | "invalid_response" | "aborted" | "execution";
  label: string; provider: "claude" | "codex" | null; stage: string; outcome: "not_sent" | "failed" | "unknown";
  nextAction: string; automaticRetry: false; at: number;
}
export function normalizeGoalPlan(input: unknown): GoalPlan;
export function goalPlanHash(plan: GoalPlan): string;
export function readGoalRecord(project: string, id: string): GoalRecord;
export function listGoalRecords(project: string): GoalRecord[];
export function createGoalRecord(project: string, input: unknown): GoalRecord;
export function updateGoalDraft(project: string, id: string, input: unknown, expectedRevision: number): GoalRecord;
export function approveGoalPlan(project: string, id: string, expectedRevision: number, expectedPlanHash: string): GoalRecord;
export function rebindRestoredGoal(input: unknown, sourceProject: string, targetProject: string): GoalRecord;
export function updateGoalExecution(project: string, id: string, expectedRevision: number, change: (record: GoalRecord) => void): GoalRecord;
export function goalAttemptDirectory(project: string, id: string, attemptId: string): string;
export function reapproveGoalExecution(project: string, id: string, expectedRevision: number, expectedPlanHash: string, workspaceRevision: string, limits?: Partial<GoalPlan["limits"]>): GoalRecord;
export function inspectGoalStoreLock(project: string): { pid: number; createdAt: number; alive: boolean; hash: string } | null;
export function recoverGoalStoreLock(project: string, expectedHash: string): void;
