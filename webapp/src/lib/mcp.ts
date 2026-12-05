// MCP 허브 — 등록된 도구 서버 상태·도구 목록·실행

export interface McpTool {
  name: string;
  description: string;
  inputSchema?: unknown;
}
export interface McpServerStatus {
  id: string;
  label: string;
  enabled: boolean;
  status: "ready" | "connecting" | "error" | "disabled" | "pending";
  error: string | null;
  tools: McpTool[];
  /** toolsAllow/toolsDeny로 감춘 도구 수 (예: git의 commit·checkout) */
  hiddenTools?: number;
}
export interface McpFlatTool {
  server: string;
  name: string;
  description: string;
  inputSchema?: unknown;
}
export interface McpRecovery {
  workdir: string; token: string; server: string; tool: string; startedAt: number; ownerAlive: boolean; canRecover: boolean;
}

/** agentId를 주면 그 에이전트에게 실제 배정된 도구만 돌려준다(배정이 다르므로 개수가 다르다) */
export async function fetchMcp(
  agentId?: string
): Promise<{ servers: McpServerStatus[]; tools: McpFlatTool[]; assignments?: Record<string, string[]>; boundProject?: string | null; recovery?: McpRecovery[]; error?: string }> {
  try {
    const r = await fetch(agentId ? `/api/mcp?agent=${encodeURIComponent(agentId)}` : "/api/mcp");
    if (!r.ok) { const data = await r.json().catch(() => ({})); return { servers: [], tools: [], error: data.error || "MCP 상태를 읽지 못했습니다." }; }
    return await r.json();
  } catch {
    return { servers: [], tools: [], error: "MCP 서버에 연결하지 못했습니다." };
  }
}

export async function recoverMcp(record: McpRecovery): Promise<void> {
  const response = await fetch("/api/mcp/recover", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workdir: record.workdir, token: record.token, externalStopped: true }) });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || "MCP 실행 잠금 복구에 실패했습니다.");
}

export async function reconnectMcp(): Promise<McpServerStatus[]> {
  const r = await fetch("/api/mcp/reconnect", { method: "POST" });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || "MCP 재연결 실패");
  return j.servers as McpServerStatus[];
}

export async function getUnityDir(): Promise<string | null> {
  try {
    const r = await fetch("/api/mcp/unity");
    if (!r.ok) return null;
    return (await r.json()).dir ?? null;
  } catch {
    return null;
  }
}

export async function saveUnityDir(dir: string): Promise<{ dir: string; exists: boolean }> {
  const r = await fetch("/api/mcp/unity", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dir }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || "유니티 경로 저장 실패");
  return { dir: j.dir, exists: j.exists };
}

export async function callMcpTool(server: string, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const r = await fetch("/api/mcp/call", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ server, name, args }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || "MCP 도구 실행 실패");
  return { isError: !!j.isError, text: j.text ?? "" };
}
