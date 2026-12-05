// AI 모델 프로바이더(로컬 Ollama / GitHub Models / NVIDIA NIM) 조회·키 등록·전환
// 실제 변경은 Vite 미들웨어(/api/models)가 ~/.openclaw/openclaw.json 을 수정하고
// 게이트웨이를 재시작하는 방식으로 반영된다.

export interface ModelOption {
  id: string; // 예: "github/openai/gpt-5-mini"
  label: string;
  note?: string;
}

export interface ModelsInfo {
  current: string;
  runtime?: "subscription" | "openclaw";
  /** 에이전트별 현재 모델 — 역할별 배정 UI용 (예: pm은 헤드급, 나머지는 경량) */
  agents: Record<string, string>;
  providers: { ollama: boolean; github: boolean; nvidia: boolean };
  subscription?: {
    claude: boolean;
    codex: boolean;
    claudeDetail: string;
    codexDetail: string;
    localFallback: string;
    localReady: boolean;
    localDetail: string;
    claudeModel: string;
    codexModel: string;
    routingMode: "role-aware" | "claude-first" | "codex-first";
    localFallbackEnabled: boolean;
    simpleLocalEnabled: boolean;
    simpleSubscriptionDefault: boolean;
    apiFallbackEnabled: boolean;
    apiFallbackModel: string;
  };
  options: ModelOption[];
  /** 제공자가 내려서 목록에서 제외된 모델 id (서버가 실제 카탈로그와 대조해 채운다) */
  retired?: string[];
  /**
   * 지금 에이전트에 배정돼 있는데 제공자가 내린 모델.
   * 비어 있지 않으면 그 에이전트들의 모든 호출이 410으로 죽는다 —
   * 증상이 "게이트웨이 연결 끊김"으로만 보여 원인을 찾기 어려우므로 반드시 배너로 알린다.
   */
  deadAssigned?: string[];
}

export function simpleRouteHint(settings: NonNullable<ModelsInfo["subscription"]>, nvidiaKey: boolean): string {
  if (settings.simpleSubscriptionDefault) return "구독 사용";
  const routes: string[] = [];
  if (settings.simpleLocalEnabled && settings.localReady) routes.push("로컬 모델");
  if (settings.apiFallbackEnabled && settings.apiFallbackModel.startsWith("nvidia/") && nvidiaKey)
    routes.push("전송 확인 후 NVIDIA 평가 API");
  return routes.length ? routes.join(" → ") : "준비된 경로 없음 · 요약·분류 요청 시 대기";
}

export async function getModelsInfo(): Promise<ModelsInfo> {
  const r = await fetch("/api/models");
  if (!r.ok) throw new Error(`모델 정보 조회 실패 (${r.status})`);
  return (await r.json()) as ModelsInfo;
}

/** 프로바이더 API 키 등록 — 저장 후 게이트웨이가 자동 재시작된다 */
export async function registerModelKey(provider: "github" | "nvidia", key: string): Promise<void> {
  const r = await fetch("/api/models", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ registerKey: { provider, key } }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || "키 등록 실패");
}

export type SubscriptionSettings = Pick<NonNullable<ModelsInfo["subscription"]>,
  "claudeModel" | "codexModel" | "routingMode" | "simpleLocalEnabled" | "simpleSubscriptionDefault" | "localFallbackEnabled" | "apiFallbackEnabled" | "apiFallbackModel">;

/** 구독 CLI 모델과 역할 라우팅 설정 저장 — 빈 모델 ID는 각 CLI 기본값을 뜻한다. */
export async function saveSubscriptionSettings(settings: SubscriptionSettings): Promise<SubscriptionSettings> {
  const r = await fetch("/api/models", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscriptionSettings: settings }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || "구독 모델 설정 저장 실패");
  return j.subscription as SubscriptionSettings;
}

/** 역할별 모델 일괄 배정 — 변경분만 넘기면 되고, 게이트웨이는 1회만 재시작된다 */
export async function setAgentModels(agentModels: Record<string, string>): Promise<void> {
  const r = await fetch("/api/models", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agentModels }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || "역할별 모델 배정 실패");
}

/** 전 에이전트의 모델 전환 — 게이트웨이가 자동 재시작된다 */
export async function switchModel(model: string): Promise<void> {
  const r = await fetch("/api/models", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || "모델 전환 실패");
}
