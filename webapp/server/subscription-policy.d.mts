export interface SubscriptionSettings {
  claudeModel: string;
  codexModel: string;
  routingMode: "role-aware" | "claude-first" | "codex-first";
  simpleLocalEnabled: boolean;
  simpleSubscriptionDefault: boolean;
  localFallbackEnabled: boolean;
  apiFallbackEnabled: boolean;
  apiFallbackModel: string;
}

export const DEFAULT_SUBSCRIPTION_SETTINGS: Readonly<SubscriptionSettings>;
export function normalizeSubscriptionModel(value: unknown): string;
export function getSubscriptionSettings(): SubscriptionSettings;
export function setSubscriptionSettings(input?: Partial<SubscriptionSettings>): SubscriptionSettings;
export function subscriptionProviderOrder(agentId: string, routingMode?: SubscriptionSettings["routingMode"]): Array<"claude" | "codex">;
export function classifySubscriptionError(error: unknown): {
  code: "aborted" | "usage_limit" | "authentication" | "model_unavailable" | "temporary" | "execution";
  label: string;
  retryable: boolean;
};
