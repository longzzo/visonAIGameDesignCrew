import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  classifySubscriptionError,
  getSubscriptionSettings,
  normalizeSubscriptionModel,
  setSubscriptionSettings,
  subscriptionProviderOrder,
} from "../server/subscription-policy.mjs";

describe.sequential("구독 모델 정책", () => {
  const previousDataRoot = process.env.VE_DATA_ROOT;
  let dataRoot = "";

  beforeEach(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vision-engine-subscription-"));
    process.env.VE_DATA_ROOT = dataRoot;
  });

  afterEach(() => {
    if (previousDataRoot === undefined) delete process.env.VE_DATA_ROOT;
    else process.env.VE_DATA_ROOT = previousDataRoot;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it("빈 모델은 CLI 기본값으로 저장하고 명시 모델은 유지한다", () => {
    expect(normalizeSubscriptionModel(" default ")).toBe("");
    expect(normalizeSubscriptionModel("gpt-6.1-sol")).toBe("gpt-6.1-sol");
    expect(() => normalizeSubscriptionModel("model; remove-item")).toThrow(/모델 ID/);

    const saved = setSubscriptionSettings({
      claudeModel: "sonnet",
      codexModel: "gpt-6.1-sol",
      routingMode: "codex-first",
      localFallbackEnabled: false,
    });
    expect(saved).toEqual({
      simpleSubscriptionDefault: false,
      simpleLocalEnabled: true,
      claudeModel: "sonnet",
      codexModel: "gpt-6.1-sol",
      routingMode: "codex-first",
      localFallbackEnabled: false,
      apiFallbackEnabled: false,
      apiFallbackModel: "",
    });
    expect(getSubscriptionSettings()).toEqual(saved);
  });

  it("역할별 자동 배치는 기획과 개발의 우선 제공자를 다르게 선택한다", () => {
    expect(subscriptionProviderOrder("scenario", "role-aware")).toEqual(["codex", "claude"]);
    expect(subscriptionProviderOrder("ugp", "role-aware")).toEqual(["claude", "codex"]);
    expect(subscriptionProviderOrder("td", "role-aware")).toEqual(["codex", "claude"]);
    expect(subscriptionProviderOrder("qa", "role-aware")).toEqual(["codex", "claude"]);
    expect(subscriptionProviderOrder("td", "claude-first")).toEqual(["claude", "codex"]);
  });

  it("신규 사용자는 구독만 사용하며 API는 명시적 동의와 모델이 필요하다", () => {
    expect(getSubscriptionSettings()).toMatchObject({ localFallbackEnabled: false, apiFallbackEnabled: false });
    expect(() => setSubscriptionSettings({ apiFallbackEnabled: true })).toThrow(/모델/);
    expect(() => setSubscriptionSettings({ apiFallbackModel: "untrusted/model" })).toThrow(/대체 API/);
    setSubscriptionSettings({ apiFallbackModel: "nvidia/test-model" });
    expect(getSubscriptionSettings().apiFallbackEnabled).toBe(false);
    setSubscriptionSettings({ localFallbackEnabled: true });
    expect(getSubscriptionSettings().localFallbackEnabled).toBe(true);
  });

  it("한도·인증·모델·중단 오류를 구분한다", () => {
    expect(classifySubscriptionError(new Error("usage limit reached")).code).toBe("usage_limit");
    expect(classifySubscriptionError(new Error("401 unauthorized")).code).toBe("authentication");
    expect(classifySubscriptionError(new Error("model not found")).code).toBe("model_unavailable");
    expect(classifySubscriptionError(new Error("작업이 중단되었습니다")).retryable).toBe(false);
  });
});
