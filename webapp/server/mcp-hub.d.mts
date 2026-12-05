// mcp-hub.mjs 타입 선언 (vite.config.ts의 동적 import용)
export function startHub(): Promise<unknown[]>;
export function statusList(): unknown[];
export function allTools(): { server: string; name: string; description: string; inputSchema: unknown }[];
export function toolsForAgent(agentId: string): { server: string; name: string; description: string; inputSchema: unknown }[];
export function assignmentsByServer(): Record<string, string[]>;
export function callTool(server: string, name: string, args: unknown): Promise<{ isError: boolean; text: string }>;
export function reconnect(): Promise<unknown[]>;
export function isStarted(): boolean;
export function readUnityDir(): string | null;
export function setUnityDir(dir: string): { dir: string; exists: boolean };
export function acquireServerSession(server: string, owner: string): {
  binding: { command: string; args: string[]; argsFix: Record<string, string>; tools: { name: string; description: string; inputSchema: unknown }[] };
  resources(): Promise<{ name: string; uri: string }[]>;
  read(uri: string): Promise<unknown>;
  call(name: string, args: Record<string, unknown>): Promise<unknown>;
  release(): void;
};
