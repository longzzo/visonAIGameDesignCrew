// dev-provider.mjs 타입 선언 (vite.config.ts 동적 import용)
import type { SimpleRouting } from "../shared/simple-routing.mjs";
export { devCompletion } from "./dev-outcome.mjs";
export interface DevStep {
  kind: string;
  [k: string]: unknown;
}
export function runDevTask(opts: {
  agentId: string;
  task: string;
  model?: string;
  maxSteps?: number;
  onStep?: (step: DevStep) => void;
}): Promise<{ ok: boolean; transcript: DevStep[]; final: string }>;
export function runCodexTask(opts: {
  agentId: string;
  task: string;
  onStep?: (step: DevStep) => void;
  readOnly?: boolean;
  signal?: AbortSignal;
  model?: string;
}): Promise<{ ok: boolean; transcript: DevStep[]; final: string; model?: string }>;
export function runClaudeTask(opts: {
  agentId: string;
  task: string;
  onStep?: (step: DevStep) => void;
  allowReadTools?: boolean;
  signal?: AbortSignal;
  model?: string;
}): Promise<{ ok: boolean; final: string; model?: string }>;
export function runSubscriptionAgent(opts: {
  agentId: string;
  task: string;
  signal?: AbortSignal;
  allowReadTools?: boolean;
  planning?: boolean;
  onStep?: (step: DevStep) => void;
  routing?: SimpleRouting;
  attachments?: { images: { path: string; mime: string; data: string }[] };
  localOnly?: boolean;
}): Promise<{ ok: boolean; final: string; engine?: string; model?: string; fallback?: boolean; route?: string[]; failures?: string[]; execution?: { actualModel?: string | null; usage?: Record<string, unknown> | null } }>;
export function localFallbackModel(): string;
export function getLocalFallbackStatus(requestedModel?: string): Promise<{ ready: boolean; model: string; detail: string }>;
export function ensureLocalFallbackStatus(): Promise<{ ready: boolean; model: string; detail: string }>;
export function runLocalFallbackAgent(opts: {
  agentId: string;
  task: string;
  signal?: AbortSignal;
  failures?: string[];
}): Promise<{ ok: boolean; final: string; engine: string }>;
export function runSubscriptionTask(opts: {
  agentId: string;
  task: string;
  routing?: SimpleRouting;
  signal?: AbortSignal;
  onStep?: (step: DevStep) => void;
}): Promise<{ ok: boolean; final: string; engine?: string; textOnly?: boolean }>;
export function runDevMeeting(opts: {
  leadId: string;
  task: string;
  engine?: "subscription" | "claude" | "codex" | "provider";
  routing?: SimpleRouting;
  signal?: AbortSignal;
  onStep?: (step: DevStep) => void;
}): Promise<{ ok: boolean; verdict: string }>;
export function resolveProvider(model: string, config: any): any;
