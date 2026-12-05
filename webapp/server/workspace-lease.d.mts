export function manageScene(body: unknown): object;
export interface WorkspaceLeaseInfo { token: string; pid: number; childPid?: number; workdir: string; owner: unknown; startedAt: number; externalPending?: { server: string; tool: string; at: number } | null }
export function processIsAlive(pid: number): boolean;
export function workspaceContains(parent: string, child: string): boolean;
export function acquireWorkspaceLease(workdir: string, owner: unknown): WorkspaceLeaseInfo & { file: string; trackChild(pid: number): void; externalPending(operation: { server: string; tool: string } | null): void; release(): void };
export function inspectWorkspaceLease(workdir: string): (WorkspaceLeaseInfo & { alive: boolean; ownerAlive: boolean; childAlive: boolean }) | null;
export function listWorkspaceLeases(): WorkspaceLeaseInfo[];
export function recoverWorkspaceLease(workdir: string, expectedToken: string, options?: { externalStopped?: boolean }): void;
