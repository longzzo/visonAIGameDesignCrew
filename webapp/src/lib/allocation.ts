export const providerNames: Record<string, string> = { claude: "Claude", codex: "Codex", ollama: "로컬 Ollama", github: "GitHub API", nvidia: "NVIDIA API" };
export type Provider = "claude" | "codex";
export async function openSubscriptionLogin(provider: Provider): Promise<string> {
  const desktop = (window as Window & { veDesktop?: {
    codexLogin?: () => Promise<{ ok: boolean; error?: string; message?:string }>;
    claudeLogin?: () => Promise<{ ok: boolean; error?: string; message?:string }>;
  } }).veDesktop;
  const open = provider === "codex" ? desktop?.codexLogin : desktop?.claudeLogin;
  if (!open) return `PC 앱에서 로그인하거나 터미널에서 ${provider === "codex" ? "codex login" : "claude auth login --claudeai"}을 실행하세요.`;
  try {
    const result = await open();
    return result?.ok ? result.message || "로그인 창을 열었습니다. 로그인을 마친 뒤 연결 상태를 다시 확인하세요."
      : result?.error || "로그인 창을 열지 못했습니다.";
  } catch (e) {
    return e instanceof Error ? e.message : "로그인 창을 열지 못했습니다.";
  }
}
export type SimpleProvider = "auto" | "local-or-nvidia" | "ollama" | "nvidia" | "subscription";
export type Preset = "quality" | "balanced" | "speed";
export interface Assignment {
  provider: Provider;
  model: string;
  effort: string;
  locked: boolean;
  allowFallback: boolean;
  simpleProvider?: SimpleProvider;
  simpleModel?: string;
}
export interface AllocationConfig {
  revision: number;
  preset: Preset;
  assignments: Record<string, Assignment>;
  models: Partial<Record<Provider, Partial<Record<Preset, string>>>>;
  previous?: unknown;
  changes?: Array<{ id: string; reason: string; changed: boolean }>;
}
export interface RunEvidence {
  goalRef?: { project: string; id: string };
  requestId?: string;
  callNumber?: number;
  agentId: string;
  provider: string;
  requestedModel: string;
  actualModel: string | null;
  effort: string;
  status: string;
  permission: string;
  fallback: boolean;
  reason: string;
  error?: string;
  startedAt: number;
  endedAt: number;
  usage?: { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
}
export function runTokenUsage(usage: RunEvidence["usage"]) {
  const fields = [
    ["입력", usage?.input_tokens ?? usage?.prompt_tokens],
    ["출력", usage?.output_tokens ?? usage?.completion_tokens],
    ["전체", usage?.total_tokens],
  ] as const;
  const reported = fields.flatMap(([label, value]) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? [`${label} ${value.toLocaleString("ko-KR")}`] : []);
  return reported.length ? reported.join(" · ") : "미보고";
}
export interface AllocationSnapshot {
  config: AllocationConfig;
  roster: Array<{ id: string; name: string; modelRole: string }>;
  history: RunEvidence[];
  simpleRequests?: Array<{ agentId: string; taskKind: string; requestId: string; endedAt: number;
    lineCheck?: {expected:number; actual:number};
    status: "completed" | "failed" | "paused"; calls: number; subscriptionCalls: number; failedCalls?: number; subscriptionAllowed?: boolean; blockedSubscriptionAttempts?: number; routeBlocks?: string[] }>;
  connections: Record<Provider, { subscription: boolean; detail: string }>;
  local: { ready: boolean; model: string; detail: string };
}
type SimpleReceipt = NonNullable<AllocationSnapshot["simpleRequests"]>[number];

type ObservedCall = Pick<RunEvidence, "requestId" | "provider" | "callNumber" | "status">;
export function callEvidenceIssue(receipt: SimpleReceipt, runs: ObservedCall[]): string | undefined {
  const { calls, subscriptionCalls } = receipt;
  const subscriptions = runs.filter(run => run.provider === "codex" || run.provider === "claude").length;
  const numbers = new Set(runs.map(run => run.callNumber));
  const mismatch = "요청 집계와 개별 호출 기록이 일치하지 않습니다.";
  if (!["completed", "paused", "failed"].includes(receipt.status))
    return "요청의 종료 상태를 확인할 수 없습니다. 원본 실행 기록을 확인하세요.";
  if (runs.some(run => !["completed", "degraded", "failed"].includes(run.status)))
    return "결과 상태를 확인할 수 없는 모델 호출이 있습니다. 원본 실행 기록을 확인하세요.";
  if (receipt.status === "paused" && (calls > 0 || subscriptionCalls > 0 || runs.length > 0))
    return "모델 연결 대기 상태에 호출 시도가 기록됐습니다. 요청 상태와 호출 기록을 확인하세요.";
  if (!Number.isSafeInteger(calls) || !Number.isSafeInteger(subscriptionCalls) ||
      calls < 0 || subscriptionCalls < 0 || subscriptionCalls > calls ||
      numbers.size !== runs.length || runs.some(run => run.requestId !== receipt.requestId ||
        typeof run.callNumber !== "number" || !Number.isSafeInteger(run.callNumber) || run.callNumber < 1 || run.callNumber > calls) ||
      subscriptions > subscriptionCalls || runs.length - subscriptions > calls - subscriptionCalls) return mismatch;
  if (receipt.failedCalls !== undefined) {
    const failures = runs.filter(run => run.status === "failed").length;
    if (!Number.isSafeInteger(receipt.failedCalls) || receipt.failedCalls < failures ||
        receipt.failedCalls > calls - (runs.length - failures))
      return "요청의 실패 횟수와 개별 호출 기록이 일치하지 않습니다.";
    if (receipt.status === "completed" && receipt.failedCalls === calls && calls > 0)
      return "요청은 완료로 표시됐지만 집계된 모델 호출은 모두 실패했습니다. 완료 근거를 확인하세요.";
  }
  if (runs.some(run => !["codex", "claude", "ollama", "nvidia", "github"].includes(run.provider)))
    return "제공자를 식별할 수 없는 호출이 있어 구독 횟수 확인이 필요합니다.";
  if (receipt.subscriptionAllowed === false && subscriptionCalls > 0)
    return `요청 당시 구독 사용이 허용되지 않았지만 구독 시도 ${subscriptionCalls}회가 기록됐습니다.`;
  if (receipt.status === "completed" && calls === 0)
    return "완료로 기록됐지만 모델 호출이 0회입니다. 처리 결과와 완료 근거를 확인하세요.";
  if (calls > 0 && runs.length === calls && receipt.status === "completed" && runs.every(run => run.status === "failed"))
    return "요청은 완료로 표시됐지만 개별 모델 호출은 모두 실패했습니다. 완료 근거를 확인하세요.";
  if (receipt.status === "completed" && runs.length === calls && !runs.some(run => run.status === "completed"))
    return "완료로 기록됐지만 성공한 모델 응답이 없습니다. 개별 호출의 결과를 확인하세요.";
  if (receipt.lineCheck && receipt.lineCheck.expected !== receipt.lineCheck.actual)
    return `요약 형식 확인 필요 · 요청 ${receipt.lineCheck.expected}줄 / 응답 ${receipt.lineCheck.actual}줄 (빈 줄 제외)`;
}

export function compareCallEvidence(receipt: SimpleReceipt | undefined, runs: ObservedCall[]): string {
  if (!receipt) return "요청 집계가 없어 전체 호출 횟수를 검증할 수 없습니다.";
  const issue = callEvidenceIssue(receipt, runs);
  if (issue) return issue;
  const { calls, subscriptionCalls } = receipt;
  if (runs.length < calls) return `개별 호출 기록 ${runs.length}/${calls}건 보존 · 전체 대조 대기`;
  if (!calls) return "요청 집계에 모델 실행 시도가 없습니다.";
  return `호출 ${calls}건 대조 완료 · Codex·Claude 구독 시도 ${subscriptionCalls}회 · 실패 ${runs.filter(run => run.status === "failed").length}회`;
}
export function summarizeSimpleRequests(receipts: SimpleReceipt[], history: ObservedCall[]) {
  let zero = 0, subscribed = 0, incomplete = 0, stopped = 0;
  for (const row of receipts) {
    const runs = history.filter(run => run.requestId === row.requestId);
    if (callEvidenceIssue(row, runs) || runs.length !== row.calls) incomplete++;
    else if (row.subscriptionCalls > 0) subscribed++;
    else if (row.status === "completed") zero++;
    else stopped++;
  }
  return { zero, subscribed, incomplete, stopped };
}
export async function loadAllocation(signal?: AbortSignal): Promise<AllocationSnapshot> {
  const res = await fetch("/api/subscription-allocation", { signal, cache: "no-store" });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || "배치 조회 실패");
  return body;
}
export class AllocationConflict extends Error {
  constructor(message: string, readonly current: AllocationConfig) { super(message); }
}
export async function changeAllocation(action: "preview" | "apply" | "restore", config: AllocationConfig): Promise<AllocationConfig> {
  const res = await fetch("/api/subscription-allocation", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, config, revision: config.revision }) });
  const body = await res.json();
  if (res.status === 409 && body.current) throw new AllocationConflict(body.error, body.current);
  if (!res.ok) throw new Error(body.error || "배치 변경 실패");
  return { ...body, revision: body.revision ?? config.revision };
}
