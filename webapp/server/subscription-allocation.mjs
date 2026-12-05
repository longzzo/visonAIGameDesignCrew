import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSubscriptionSettings, normalizeSubscriptionModel, subscriptionProviderOrder, classifySubscriptionError } from "./subscription-policy.mjs";

const repo = () => path.resolve(process.env.VE_REPO_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."));
const root = () => path.resolve(process.env.VE_DATA_ROOT || repo());
const file = () => path.join(root(), "config", "subscription-allocation.json");
const historyFile = () => path.join(root(), "workspace", "subscription-runs.json");
const read = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; } };
const write = (p, value) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, p);
};
export const allocationRoster = () => read(path.join(repo(), "config", "agents.manifest.json"), { agents: [] }).agents;
export const getAllocation = () => read(file(), { revision: 0, preset: "balanced", assignments: {}, models: {} });
const providers = new Set(["claude", "codex"]);
const simpleProviders = new Set(["auto", "local-or-nvidia", "ollama", "nvidia", "subscription"]);
const presets = new Set(["quality", "balanced", "speed"]);

function normalize(input) {
  if (!input || typeof input !== "object" || !presets.has(input.preset)) throw new Error("배치 프리셋을 확인하세요.");
  const known = new Set(allocationRoster().map(a => a.id));
  const assignments = {};
  for (const [id, value] of Object.entries(input.assignments || {})) {
    if (!known.has(id) || !value || !providers.has(value.provider)) throw new Error("역할·제공자 배치가 올바르지 않습니다.");
    const effort = String(value.effort || "");
    if (!["", "low", "medium", "high"].includes(effort) || (value.provider === "claude" && effort)) throw new Error("지원하지 않는 추론 설정입니다.");
    const simpleProvider = value.simpleProvider ?? "auto";
    if (!simpleProviders.has(simpleProvider)) throw new Error("간단한 작업의 제공자를 확인하세요.");
    const simpleModel = normalizeSubscriptionModel(value.simpleModel);
    if (simpleModel && !["ollama", "nvidia"].includes(simpleProvider)) throw new Error("간단한 작업에 지정할 모델의 제공자를 선택하세요.");
    assignments[id] = {
      provider: value.provider, model: normalizeSubscriptionModel(value.model), effort,
      locked: value.locked === true, allowFallback: value.allowFallback !== false,
      ...(simpleProvider !== "auto" ? { simpleProvider, simpleModel } : {}),
    };
  }
  const models = {};
  for (const provider of providers) {
    models[provider] = {};
    for (const tier of presets) models[provider][tier] = normalizeSubscriptionModel(input.models?.[provider]?.[tier]);
  }
  return { preset: input.preset, assignments, models };
}

// 미리보기와 실제 실행이 동일한 배치 데이터와 우선순위를 사용한다.
export function previewAllocation(input, settings = getSubscriptionSettings()) {
  const next = normalize(input);
  const changes = [];
  for (const agent of allocationRoster()) {
    const before = next.assignments[agent.id];
    if (before?.locked) { changes.push({ id: agent.id, reason: "수동 고정 보존", changed: false }); continue; }
    const provider = subscriptionProviderOrder(agent.id, settings.routingMode)[0];
    const tier = next.preset === "balanced" && ["head", "reviewer"].includes(agent.modelRole) ? "quality" : next.preset;
    const model = next.models[provider][tier] || settings[`${provider}Model`];
    const assignment = {
      provider, model, effort: provider === "codex" ? (tier === "quality" ? "high" : tier === "speed" ? "low" : "medium") : "",
      locked: false, allowFallback: before?.allowFallback !== false,
      ...(before?.simpleProvider ? { simpleProvider: before.simpleProvider, simpleModel: before.simpleModel } : {}),
    };
    next.assignments[agent.id] = assignment;
    changes.push({ id: agent.id, reason: `${agent.role || agent.name} · ${tier === "quality" ? "품질" : tier === "speed" ? "속도" : "균형"} 기준${model ? "" : " · 모델 미지정: CLI 기본값"}`, changed: JSON.stringify(before) !== JSON.stringify(assignment) });
  }
  return { ...next, changes };
}

export function saveAllocation(input, expectedRevision) {
  const current = getAllocation();
  if (expectedRevision !== current.revision) throw Object.assign(new Error("다른 창에서 배치가 바뀌었습니다. 최신 저장본을 확인하세요."), {
    code: "ALLOCATION_REVISION_CONFLICT", current,
  });
  const next = { ...normalize(input), revision: current.revision + 1, previous: normalize(current) };
  write(file(), next);
  return next;
}

export function restoreAllocation(expectedRevision) {
  const current = getAllocation();
  if (!current.previous) throw new Error("복원할 이전 배치가 없습니다.");
  return saveAllocation(current.previous, expectedRevision);
}

export function resolveAllocation(agentId, { provider, writeAccess = false, planning = false } = {}) {
  const settings = getSubscriptionSettings();
  const assigned = getAllocation().assignments[agentId];
  // 쓰기 작업은 현재 쓰기를 지원하는 Codex 어댑터로만 실행한다.
  if (writeAccess && assigned?.provider === "claude" && assigned.locked && !assigned.allowFallback) {
    throw new Error("이 역할은 Claude로 고정되어 있습니다. Claude로 파일을 구현하려면 개발 작업에서 ‘구현 목표 초안 열기’를 선택하세요.");
  }
  const primary = writeAccess ? "codex" : provider || assigned?.provider || subscriptionProviderOrder(planning ? "td" : agentId, settings.routingMode)[0];
  const order = assigned?.allowFallback === false ? [primary] : [primary, primary === "claude" ? "codex" : "claude"];
  return {
    provider: primary, order, allowFallback: assigned?.allowFallback !== false,
    locked: assigned?.locked === true, simpleProvider: assigned?.simpleProvider || (settings.simpleSubscriptionDefault ? "subscription" : "auto"), simpleModel: assigned?.simpleModel || "",
    model: assigned?.provider === primary ? assigned.model : settings[`${primary}Model`],
    effort: assigned?.provider === primary ? assigned.effort : "",
    reason: writeAccess ? "파일 구현: Codex 쓰기 권한" : planning ? "총괄 계획" : assigned ? "저장된 역할 배치" : "공통 배치 방식",
  };
}

const requestScope = new AsyncLocalStorage();
const receiptDirectory = () => path.join(root(), "workspace", "simple-model-requests");
function receiptFiles(dir) {
  return fs.readdirSync(dir).filter(name => /^\d{13}-[a-f0-9-]{36}\.json$/.test(name)).sort().reverse();
}
export function getSimpleRequestHistory() {
  const dir = receiptDirectory();
  if (!fs.existsSync(dir)) return [];
  return receiptFiles(dir).slice(0, 80).map(name => {
    const row = read(path.join(dir, name), null);
    if (row?.status === "failed" && row.stopReason === "model-unavailable-before-call") {
      return { ...row, status: "paused" };
    }
    return row;
  }).filter(Boolean);
}
function saveSimpleReceipt(request, status) {
  if (!request.simple) return;
  const dir = receiptDirectory(), endedAt = Date.now();
  write(path.join(dir, endedAt + "-" + request.id + ".json"), {
    ...request.simple, requestId: request.id, startedAt: request.startedAt, endedAt,
    // 4.5.66은 failed 이외의 값을 모두 완료로 표시한다.
    ...(status === "paused" ? { status: "failed", stopReason: "model-unavailable-before-call" } : { status }),
    calls: request.next, subscriptionCalls: request.subscriptionCalls, failedCalls: request.failedCalls,
  });
  for (const name of receiptFiles(dir).slice(80)) fs.rmSync(path.join(dir, name), { force: true });
}
export function markSimpleRequest(agentId, taskKind, subscriptionAllowed) {
  const request = requestScope.getStore();
  if (request && !request.simple) request.simple = { agentId, taskKind, subscriptionAllowed, blockedSubscriptionAttempts: 0 };
}
export async function withinModelRequest(work) {
  if (requestScope.getStore()) return work();
  const request = { id: randomUUID(), next: 0, subscriptionCalls: 0, failedCalls: 0, startedAt: Date.now() };
  let status = "failed";
  try {
    const result = await requestScope.run(request, work);
    status = "completed";
    if (request.simple && result?.lineCheck) {
      request.simple.lineCheck = result.lineCheck;
      if (result.lineCheck.expected !== result.lineCheck.actual) status = "failed";
    }
    if (request.simple && result?.execution?.requestId === request.id) {
      return { ...result, execution: { ...result.execution, requestCounts: { calls: request.next, subscriptionCalls: request.subscriptionCalls, failedCalls: request.failedCalls } } };
    }
    return result;
  } catch (error) {
    if (request.next === 0 && error instanceof Error && error.message.startsWith("[AI_PAUSED]")) {
      status = "paused";
      if (request.simple && Array.isArray(error.routeBlocks)) {
        const allowed = ["local_disabled", "local_unavailable", "nvidia_unconfigured", "nvidia_confirmation", "nvidia_sensitive", "nvidia_unavailable"];
        request.simple.routeBlocks = allowed.filter(code => error.routeBlocks.includes(code));
      }
    }
    throw error;
  } finally {
    try { saveSimpleReceipt(request, status); } catch { console.warn("간단한 작업의 모델 호출 집계를 저장하지 못했습니다."); }
  }
}

export function getRunHistory() { return read(historyFile(), []).slice(-80).reverse(); }

/** 프롬프트/본문/비밀정보 없이 실제 실행 결과만 기록한다. */
export async function observeSubscriptionRun(meta, work) {
  const startedAt = Date.now();
  const request = requestScope.getStore();
  if (request && providers.has(meta.provider)) {
    if (request.simple?.subscriptionAllowed === false) {
      request.simple.blockedSubscriptionAttempts = (request.simple.blockedSubscriptionAttempts ?? 0) + 1;
      throw new Error("이 간단 작업에서는 하위 작업도 구독 모델을 호출할 수 없습니다.");
    }
    request.subscriptionCalls++;
  }
  const entry = { ...meta, ...(request && { requestId: request.id, callNumber: ++request.next }), startedAt, status: "failed", actualModel: null, usage: null };
  try {
    const result = await work();
    if (result.empty || !result.final?.trim()) throw new Error("완료된 응답 본문이 없습니다.");
    entry.status = result.degraded ? "degraded" : "completed";
    if (result.requestedModel !== undefined) entry.requestedModel = result.requestedModel;
    entry.actualModel = result.actualModel || null;
    entry.usage = result.usage || null;
    return { ...result, execution: { ...entry, endedAt: Date.now() } };
  } catch (error) {
    if (request) request.failedCalls++;
    entry.error = classifySubscriptionError(error).label;
    throw error;
  } finally {
    entry.endedAt = Date.now();
    // 기록 저장 실패 때문에 이미 완료된 구현을 재실행하지 않는다.
    try { write(historyFile(), [...read(historyFile(), []), entry].slice(-80)); } catch { /* 실행 결과 보존 */ }
  }
}
