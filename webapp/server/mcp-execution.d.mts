export interface McpRecovery {
  workdir: string; token: string; server: string; tool: string; startedAt: number; ownerAlive: boolean; canRecover: boolean;
}
export function acquireMcpExecution(servers: string[], owner: Record<string, unknown>): Promise<{
  roots: string[];
  read(server: string, resourceName: string): Promise<unknown>;
  tools: { server: string; name: string; description: string; inputSchema: unknown }[];
  call(server: string, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }>;
  release(): void;
}>;
export function listMcpRecovery(): McpRecovery[];
export function recoverMcpExecution(input: { workdir: string; token: string; externalStopped: boolean }): { recovered: boolean };
