export interface WorkspaceSnapshot {
  workdir: string;
  capturedAt: number;
  revision: string;
  files: { path: string; sha256: string; bytes: number; text?: string }[];
}
export interface GoalChange { operation: "write"; path: string; beforeHash: string | null; content: string }
export interface AppliedChange { path: string; beforeHash: string | null; afterHash: string; backup: string | null; applied: boolean }
export function digest(data: string | Uint8Array): string;
export function safeRelativeFile(value: unknown): string;
export function canonicalWorkdir(workdir: string): string;
export function inGoalScope(relative: string, scope: string[]): boolean;
export function snapshotGoalWorkspace(plan: { workdir: string; scope: string[] }, options?: { includeText?: boolean }): WorkspaceSnapshot;
export function applyGoalChanges(plan: { workdir: string; scope: string[] }, changes: GoalChange[], expectedRevision: string, journalDirectory: string, signal?: AbortSignal): {
  before: WorkspaceSnapshot; after: WorkspaceSnapshot; journal: string; changes: AppliedChange[];
};
export function inspectGoalJournal(journalFile: string): {
  version: 1; status: string; workdir: string; beforeRevision: string; afterRevision?: string;
  changes: (AppliedChange & { currentHash: string | null; state: "applied" | "not_applied" | "conflict" })[];
};
