// 구독 AI 모델 선택과 폴백 정책을 PC 로컬 설정에 안전하게 저장한다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = () => path.resolve(process.env.VE_REPO_ROOT || path.resolve(moduleDir, "..", ".."));
const dataRoot = () => path.resolve(process.env.VE_DATA_ROOT || repoRoot());
const pcConfigFile = () => path.join(dataRoot(), "config", "pc-app.json");

export const DEFAULT_SUBSCRIPTION_SETTINGS = Object.freeze({
  claudeModel: "",
  codexModel: "",
  routingMode: "role-aware",
  simpleSubscriptionDefault: false,
  simpleLocalEnabled: true,
  localFallbackEnabled: false,
  apiFallbackEnabled: false,
  apiFallbackModel: "",
});

const ROUTING_MODES = new Set(["role-aware", "claude-first", "codex-first"]);
const IMPLEMENTATION_AGENTS = new Set(["uarch", "ugp", "netcode", "techart", "edtool"]);

const readJson = (file, fallback = {}) => {
  try { return JSON.parse(fs.readFileSync(file, "utf-8")); } catch { return fallback; }
};

const writeJsonAtomic = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
  fs.renameSync(tmp, file);
};

export function normalizeSubscriptionModel(value) {
  const model = String(value || "").trim();
  if (!model || model === "default") return "";
  if (model.length > 120 || !/^[a-z0-9][a-z0-9._:/-]*$/i.test(model)) {
    throw new Error("모델 ID는 영문·숫자로 시작하고 영문, 숫자, ., _, :, /, -만 사용할 수 있습니다.");
  }
  return model;
}

export function getSubscriptionSettings() {
  const stored = readJson(pcConfigFile())?.subscription || {};
  let claudeModel = "";
  let codexModel = "";
  try { claudeModel = normalizeSubscriptionModel(stored.claudeModel); } catch { /* 잘못된 기존 값은 기본값 */ }
  try { codexModel = normalizeSubscriptionModel(stored.codexModel); } catch { /* 잘못된 기존 값은 기본값 */ }
  return {
    claudeModel,
    codexModel,
    routingMode: ROUTING_MODES.has(stored.routingMode) ? stored.routingMode : DEFAULT_SUBSCRIPTION_SETTINGS.routingMode,
    simpleSubscriptionDefault: stored.simpleSubscriptionDefault === true,
    simpleLocalEnabled: stored.simpleLocalEnabled !== false,
    localFallbackEnabled: stored.localFallbackEnabled === true,
    apiFallbackEnabled: stored.apiFallbackEnabled === true,
    apiFallbackModel: /^(github|nvidia)\/[a-z0-9][a-z0-9._:/-]*$/i.test(stored.apiFallbackModel || "") ? stored.apiFallbackModel : "",
  };
}

export function setSubscriptionSettings(input = {}) {
  const current = getSubscriptionSettings();
  const next = {
    claudeModel: Object.hasOwn(input, "claudeModel") ? normalizeSubscriptionModel(input.claudeModel) : current.claudeModel,
    codexModel: Object.hasOwn(input, "codexModel") ? normalizeSubscriptionModel(input.codexModel) : current.codexModel,
    routingMode: Object.hasOwn(input, "routingMode") ? String(input.routingMode || "") : current.routingMode,
    simpleSubscriptionDefault: Object.hasOwn(input, "simpleSubscriptionDefault") ? input.simpleSubscriptionDefault === true : current.simpleSubscriptionDefault,
    simpleLocalEnabled: Object.hasOwn(input, "simpleLocalEnabled") ? input.simpleLocalEnabled === true : current.simpleLocalEnabled,
    localFallbackEnabled: Object.hasOwn(input, "localFallbackEnabled")
      ? input.localFallbackEnabled === true
      : current.localFallbackEnabled,
    apiFallbackEnabled: Object.hasOwn(input, "apiFallbackEnabled") ? input.apiFallbackEnabled === true : current.apiFallbackEnabled,
    apiFallbackModel: Object.hasOwn(input, "apiFallbackModel") ? normalizeSubscriptionModel(input.apiFallbackModel) : current.apiFallbackModel,
  };
  if (next.apiFallbackModel && !/^(github|nvidia)\/.+/.test(next.apiFallbackModel)) throw new Error("대체 API는 등록한 GitHub Models 또는 NVIDIA 모델만 선택하세요.");
  if (next.apiFallbackEnabled && !next.apiFallbackModel) throw new Error("자동 전환할 API 모델을 선택하세요.");
  if (!ROUTING_MODES.has(next.routingMode)) throw new Error("지원하지 않는 구독 라우팅 방식입니다.");
  const cfg = readJson(pcConfigFile());
  cfg.subscription = next;
  cfg.updatedAt = Date.now();
  writeJsonAtomic(pcConfigFile(), cfg);
  return next;
}

/** 기술 명세·로드맵을 맡는 td를 포함해 기획·총괄·검토는 Codex, 구현 담당은 Claude가 우선한다. */
export function subscriptionProviderOrder(agentId, routingMode = "role-aware") {
  if (routingMode === "claude-first") return ["claude", "codex"];
  if (routingMode === "codex-first") return ["codex", "claude"];
  return IMPLEMENTATION_AGENTS.has(agentId) ? ["claude", "codex"] : ["codex", "claude"];
}

export function classifySubscriptionError(error) {
  const message = String(error?.message || error || "");
  if (/중단|aborted?|aborterror|cancelled?/i.test(message)) return { code: "aborted", label: "사용자 중단", retryable: false };
  if (/usage.?limit|rate.?limit|quota|credit|한도|429|too many requests/i.test(message)) return { code: "usage_limit", label: "사용량 한도", retryable: true };
  if (/login|로그인|unauthorized|forbidden|auth|401|403|token.+(?:expired|invalid)/i.test(message)) return { code: "authentication", label: "인증 문제", retryable: true };
  if (/model.+(?:not found|unsupported|unavailable|invalid)|지원하지 않는 모델|알 수 없는 모델|404/i.test(message)) return { code: "model_unavailable", label: "모델 사용 불가", retryable: true };
  if (/overload|temporar|timeout|시간 초과|timed out|connection|network|502|503|504/i.test(message)) return { code: "temporary", label: "일시적 오류", retryable: true };
  return { code: "execution", label: "실행 오류", retryable: true };
}
