import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareCallEvidence, runTokenUsage, summarizeSimpleRequests } from "../src/lib/allocation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

it("실행 기록에 제공자가 보고한 토큰만 표시하며 미보고와 0을 구분한다", () => {
  expect(runTokenUsage({ input_tokens: 70, output_tokens: 14 })).toBe("입력 70 · 출력 14");
  expect(runTokenUsage({ prompt_tokens: 0, completion_tokens: 10, total_tokens: 10 })).toBe("입력 0 · 출력 10 · 전체 10");
  expect(runTokenUsage({ total_tokens: 6 })).toBe("전체 6");
  expect(runTokenUsage({ output_tokens: 0 })).toBe("출력 0");
  expect(runTokenUsage(null)).toBe("미보고");
});

describe("요청 단위 호출 대조", () => {
  const receipt = { agentId: "qa", taskKind: "tag", requestId: "r", endedAt: 1, status: "completed" as const, calls: 2, subscriptionCalls: 0 };
  const first = { requestId: "r", provider: "ollama", callNumber: 1, status: "completed" };
  const second = { ...first, provider: "nvidia", callNumber: 2 };
  it("성공한 호출이 섞여 있어도 다른 호출의 상태가 누락되면 검증을 보류한다", () => {
    const calls = [first, { ...second, status: "" }];
    expect(compareCallEvidence(receipt, calls)).toContain("결과 상태를 확인할 수 없는");
    expect(summarizeSimpleRequests([receipt], calls)).toEqual({ zero: 0, subscribed: 0, stopped: 0, incomplete: 1 });
    const unknown = JSON.parse(JSON.stringify({ ...receipt, status: "interrupted" }));
    expect(compareCallEvidence(unknown, [first, second])).toContain("종료 상태를 확인할 수 없습니다");
    expect(summarizeSimpleRequests([unknown], [first, second]).incomplete).toBe(1);
  });
  it("보존된 호출 전체로 확인한 완료만 구독 0회 성공으로 집계한다", () => {
    const receipts = [
      receipt, { ...receipt, requestId: "partial" },
      { ...receipt, requestId: "halt", status: "paused" as const, calls: 0 },
      { ...receipt, requestId: "paid", calls: 1, subscriptionCalls: 1 },
      { ...receipt, requestId: "bad", calls: 0 },
    ];
    expect(summarizeSimpleRequests(receipts, [first, second, { ...first, requestId: "partial" },
      { ...first, requestId: "paid", provider: "claude" }])).toEqual({ zero: 1, subscribed: 1, stopped: 1, incomplete: 2 });
  });
  it("실행 순서 번호와 제공자별 합계가 맞아야 구독 0회를 대조 완료한다", () => {
    expect(compareCallEvidence(receipt, [second, first])).toContain("구독 시도 0회");
    expect(compareCallEvidence({ ...receipt, subscriptionCalls: 1 }, [second, { ...first, provider: "claude" }])).toContain("구독 시도 1회");
  });
  it("실패 합계를 남은 개별 기록과 대조하고 오래된 집계도 지원한다", () => {
    const failed = { ...first, status: "failed" as const };
    const attempts = [failed, second];
    expect(compareCallEvidence({ ...receipt, failedCalls: 1 }, attempts)).toContain("실패 1회");
    expect(compareCallEvidence(receipt, attempts)).toContain("실패 1회");
    expect(compareCallEvidence({ ...receipt, failedCalls: 0 }, [failed])).toContain("일치하지 않습니다");
    expect(compareCallEvidence({ ...receipt, failedCalls: 2 }, [second])).toContain("일치하지 않습니다");
    expect(compareCallEvidence({ ...receipt, failedCalls: 2 }, [])).toContain("모두 실패");
    expect(compareCallEvidence({ ...receipt, failedCalls: 1 }, [failed])).toContain("1/2건");
  });
  it("요청 당시 허용하지 않은 구독 시도를 호출 합계가 일치해도 검출한다", () => {
    const observed = [second, { ...first, provider: "claude" }];
    const used = { ...receipt, subscriptionCalls: 1 };
    expect(compareCallEvidence({ ...used, subscriptionAllowed: false }, observed)).toContain("허용되지 않았지만");
    expect(compareCallEvidence({ ...used, subscriptionAllowed: false }, [])).toContain("구독 시도 1회");
    expect(compareCallEvidence({ ...used, subscriptionAllowed: true }, observed)).toContain("대조 완료");
  });
  it("집계 부재, 개별 기록 유실, 호출 전 중단을 구분한다", () => {
    expect(compareCallEvidence(undefined, [first])).toContain("검증할 수 없습니다");
    expect(compareCallEvidence(receipt, [second])).toContain("1/2건");
    expect(compareCallEvidence({ ...receipt, calls: 0, status: "failed" }, [])).toContain("실행 시도가 없습니다");
  });
  it("대기 중 호출과 완료 근거 누락을 검출하고 정상 대체 실행을 인정한다", () => {
    const paused = { ...receipt, status: "paused" as const, calls: 0 };
    expect(compareCallEvidence(paused, [])).toContain("실행 시도가 없습니다");
    expect(compareCallEvidence(paused, [first])).toContain("대기 상태에 호출");
    expect(compareCallEvidence({ ...paused, calls: 1 }, [])).toContain("대기 상태에 호출");
    const failed = { ...first, status: "failed" };
    expect(compareCallEvidence({ ...receipt, calls: 0 }, [])).toContain("모델 호출이 0회");
    expect(compareCallEvidence(receipt, [failed, { ...second, status: "degraded" }])).toContain("성공한 모델 응답이 없습니다");
    expect(compareCallEvidence(receipt, [{ ...second, status: "degraded" }])).toContain("1/2건");
    expect(compareCallEvidence(receipt, [failed, { ...second, status: "failed" }])).toContain("완료 근거를 확인");
    expect(compareCallEvidence(receipt, [failed, second])).toContain("대조 완료");
  });
  it("개수만 같은 중복·다른 요청·잘못된 순서와 구독 횟수 모순을 검출한다", () => {
    for (const extra of [first, { ...second, requestId: "x" }, { ...second, callNumber: 3 }, { ...second, provider: "codex" }]) {
      expect(compareCallEvidence(receipt, [first, extra])).toContain("일치하지 않습니다");
    }
    expect(compareCallEvidence(receipt, [first, { ...second, provider: "unknown" }])).toContain("제공자를 식별할 수 없는");
  });
});

const mocks = vi.hoisted(() => ({ status: vi.fn(), claude: vi.fn(), start: vi.fn(), events: [] as any[] }));
vi.mock("../server/subscription-agents.mjs", () => ({
  getSubscriptionStatus: mocks.status, runClaudeSubscription: mocks.claude,
  withSubscriptionSlot: (fn: any) => fn(), subscriptionEnvironment: () => ({}),
  findCodexExecutable: () => "fixture-codex",
}));
vi.mock("node:child_process", async original => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, spawn: (_exe: string, args: string[], options: any) => {
    mocks.start(args);
    const output = mocks.events.map(event => JSON.stringify(event)).join("\n") + "\n";
    return actual.spawn(process.execPath, ["-e", `process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(${JSON.stringify(output)}));`], options);
  } };
});
vi.mock("../server/readiness.mjs", () => ({ resolveCodexWorkdir: () => ({ dir: process.env.VE_DATA_ROOT!, exists: true, writable: true }) }));
import { previewAllocation, getAllocation, saveAllocation, restoreAllocation, getRunHistory, resolveAllocation } from "../server/subscription-allocation.mjs";
import { runSubscriptionAgent, runCodexTask, runLocalFallbackAgent } from "../server/dev-provider.mjs";
import { setSubscriptionSettings } from "../server/subscription-policy.mjs";

describe.sequential("배치가 실제 실행으로 이어지는지 검증", () => {
  let temp = "";
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-assignment-"));
    vi.stubEnv("VE_DATA_ROOT", temp);
    mocks.status.mockResolvedValue({ claude: { subscription: true }, codex: { subscription: true } });
    mocks.claude.mockResolvedValue({ ok: true, final: "확인된 응답", actualModel: "claude-observed", empty: false });
    mocks.events = [{ type: "item.completed", item: { type: "agent_message", text: "구독 응답" } }, { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 3 } }];
    mocks.start.mockClear();
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(temp, { recursive: true, force: true }); });

  it("역할별 기본 계획은 Codex를 우선하고 개별 역할 설정을 존중한다", async () => {
    expect(resolveAllocation("td", { planning: true }).order).toEqual(["codex", "claude"]);
    const plan = await runSubscriptionAgent({ agentId: "td", task: "작업 범위 계획", planning: true });
    expect(plan.engine).toBe("codex-subscription");
    expect(getRunHistory()[0]).toMatchObject({ provider: "codex", permission: "read-only" });
    expect(mocks.claude).not.toHaveBeenCalled();
    const config = getAllocation();
    config.assignments.td = { provider: "claude", locked: true, allowFallback: false };
    saveAllocation(config, 0);
    expect(resolveAllocation("td", { planning: true }).order).toEqual(["claude"]);
  });

  it("미리보기는 쓰지 않고 고정을 보존하며 저장·이전 복원 충돌을 검사한다", () => {
    const config = getAllocation();
    config.models = { codex: { quality: "quality-model" }, claude: { balanced: "balanced-model" } };
    config.assignments = { scenario: { provider: "codex", model: "fixed-model", effort: "low", locked: true, allowFallback: false } };
    const preview = previewAllocation(config);
    expect(getAllocation().assignments).toEqual({});
    expect(preview.assignments.scenario.model).toBe("fixed-model");
    expect(preview.assignments.pm.model).toBe("quality-model");
    expect(preview.assignments.ugp).toMatchObject({ provider: "claude", model: "balanced-model" });
    const saved = saveAllocation(preview, 0);
    expect(resolveAllocation("scenario").order).toEqual(["codex"]);
    expect(() => saveAllocation(preview, 0)).toThrow(/다른 창/);
    const restored = restoreAllocation(saved.revision);
    expect(restored.assignments).toEqual({});
  });

  it("역할의 간단한 작업 모델은 프리셋 변경·적용·복원 뒤에도 실제 배정에 반영한다", () => {
    const config = previewAllocation(getAllocation());
    Object.assign(config.assignments.pm, { simpleProvider: "ollama", simpleModel: "qwen3.5:4b" });
    const local = saveAllocation(previewAllocation(config), 0);
    expect(resolveAllocation("pm")).toMatchObject({ simpleProvider: "ollama", simpleModel: "qwen3.5:4b" });
    local.assignments.pm.simpleProvider = "nvidia";
    local.assignments.pm.simpleModel = "example/hosted-model";
    const hosted = saveAllocation(previewAllocation(local), local.revision);
    expect(resolveAllocation("pm")).toMatchObject({ simpleProvider: "nvidia", simpleModel: "example/hosted-model" });
    restoreAllocation(hosted.revision);
    expect(resolveAllocation("pm").simpleProvider).toBe("ollama");
    const invalid = getAllocation();
    invalid.assignments.pm.simpleProvider = "unregistered";
    expect(() => saveAllocation(invalid, invalid.revision)).toThrow(/제공자/);
  });

  it("자동 배정된 모델·추론 설정이 CLI에 전달되고 실제 모델은 추측하지 않는다", async () => {
    const preview = previewAllocation({ ...getAllocation(), preset: "quality", models: { codex: { quality: "chosen-model" } } });
    saveAllocation(preview, 0);
    await runSubscriptionAgent({ agentId: "review", task: "검토" });
    const args = mocks.start.mock.calls[0][0] as string[];
    expect(args[args.indexOf("--model") + 1]).toBe("chosen-model");
    expect(args).toContain('model_reasoning_effort="high"');
    expect(args[args.indexOf("--sandbox") + 1]).toBe("read-only");
    const record = getRunHistory()[0];
    expect(record).toMatchObject({ status: "completed", provider: "codex", requestedModel: "chosen-model", actualModel: null });
    expect(record).not.toHaveProperty("task");
  });

  it("Claude 한도 오류 후 Codex 전환은 실패와 성공을 각각 기록한다", async () => {
    mocks.claude.mockRejectedValueOnce(new Error("usage limit reached"));
    const result = await runSubscriptionAgent({ agentId: "ugp", task: "개발 명세 확인" });
    expect(result.fallback).toBe(true);
    expect(result.execution.requestCounts).toEqual({ calls: 2, subscriptionCalls: 2, failedCalls: 1 });
    const history = getRunHistory();
    expect(history[0]).toMatchObject({ provider: "codex", status: "completed", fallback: true });
    expect(history[0].requestId).toEqual(expect.any(String));
    expect(history[1].requestId).toBe(history[0].requestId);
    expect(history.map(row => row.callNumber)).toEqual([2, 1]);
    expect(history[1]).toMatchObject({ provider: "claude", status: "failed", error: "사용량 한도" });
  });

  it("대체 금지 역할은 실패해도 다른 구독을 실행하지 않는다", async () => {
    saveAllocation({ ...getAllocation(), assignments: { scenario: { provider: "claude", model: "", locked: true, allowFallback: false } } }, 0);
    mocks.claude.mockRejectedValueOnce(new Error("usage limit reached"));
    await expect(runSubscriptionAgent({ agentId: "scenario", task: "기획" })).rejects.toThrow();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("총괄 계획도 명시적 역할 고정을 지키고 Claude 실제 모델을 기록한다", async () => {
    saveAllocation({ ...getAllocation(), assignments: { td: { provider: "codex", model: "chosen-model", locked: true, allowFallback: false } } }, 0);
    expect(resolveAllocation("td", { planning: true }).provider).toBe("codex");
    await runSubscriptionAgent({ agentId: "ugp", task: "개발 명세 확인" });
    expect(getRunHistory()[0]).toMatchObject({ provider: "claude", actualModel: "claude-observed", status: "completed" });
  });

  it("사용자 중단과 빈 응답은 성공으로 기록하지 않는다", async () => {
    mocks.claude.mockRejectedValueOnce(new Error("작업이 중단되었습니다"));
    await expect(runSubscriptionAgent({ agentId: "ugp", task: "구현 명세 확인" })).rejects.toThrow(/중단/);
    expect(mocks.start).not.toHaveBeenCalled();
    expect(getRunHistory()[0]).toMatchObject({ status: "failed", error: "사용자 중단" });
    mocks.events = [{ type: "turn.completed" }];
    await expect(runCodexTask({ agentId: "review", task: "검토", readOnly: true })).rejects.toThrow(/완료/);
  });

  it("쓰기 지원 없는 고정 모델을 구현으로 몰래 바꾸지 않고 미완료 스트림을 성공 처리하지 않는다", async () => {
    saveAllocation({ ...getAllocation(), assignments: { td: { provider: "claude", model: "", locked: true, allowFallback: false } } }, 0);
    await expect(runCodexTask({ agentId: "td", task: "구현" })).rejects.toThrow(/고정/);
    mocks.events = [{ type: "item.completed", item: { type: "agent_message", text: "중간 응답" } }];
    await expect(runCodexTask({ agentId: "review", task: "검토", readOnly: true })).rejects.toThrow(/완료/);
    expect(getRunHistory()[0].status).toBe("failed");
  });

  it("설치된 로컬 대체 모델을 기록하되 제안만 생성한 경우 구현 성공으로 처리하지 않는다", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true, json: async () => url.endsWith("/api/tags") ? { models: [{ name: "qwen3.5:9b" }] }
        : { model: "qwen3.5:9b", done: true, message: { content: "변경안만 제안합니다" }, prompt_eval_count: 10, eval_count: 4 },
    })));
    const result = await runLocalFallbackAgent({ agentId: "td", task: "구현 대응안", degraded: true });
    expect(result.ok).toBe(false);
    expect(getRunHistory()[0]).toMatchObject({ provider: "ollama", status: "degraded", requestedModel: "qwen3.5:9b", actualModel: "qwen3.5:9b" });
  });

  it.each([{ done: false }, { done: true, done_reason: "length" }, {}])(
    "구독 한도 이후 잘린 로컬 응답을 실패로 기록한다 %j", async completion => {
      mocks.status.mockResolvedValue({ claude: { subscription: true }, codex: { subscription: false } });
      mocks.claude.mockRejectedValueOnce(new Error("usage limit reached"));
      setSubscriptionSettings({ localFallbackEnabled: true, apiFallbackEnabled: false });
      const fetchMock = vi.fn(async (url: string) => ({
        ok: true, json: async () => url.endsWith("/api/tags") ? { models: [{ name: "qwen3.5:4b" }] }
          : { model: "qwen3.5:4b", message: { content: "중간 출력" }, ...completion },
      }));
      vi.stubGlobal("fetch", fetchMock);
      await expect(runSubscriptionAgent({ agentId: "ugp", task: "작업 명세 검토" })).rejects.toThrow("[AI_PAUSED]");
      expect(getRunHistory().map(row => [row.provider, row.status])).toEqual([["ollama","failed"],["claude","failed"]]);
      expect(fetchMock.mock.calls.map(([url])=>new URL(url).pathname)).toEqual(["/api/tags","/api/chat"]);
      expect(mocks.start).not.toHaveBeenCalled();
    }
  );

  it("기본 구독 모드는 키·Ollama 없이 실행하며 모두 실패하면 추가 호출 없이 중지한다", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await runSubscriptionAgent({ agentId: "review", task: "구독 확인" });
    expect(fetchMock).not.toHaveBeenCalled();
    mocks.status.mockResolvedValue({ claude: { subscription: false }, codex: { subscription: false } });
    await expect(runSubscriptionAgent({ agentId: "review", task: "확인" })).rejects.toThrow("[AI_PAUSED]");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("로컬 실패 후 허용된 API로 전환하되 중단 요청은 대체 호출하지 않는다", async () => {
    const configPath = path.join(temp, "openclaw.json");
    fs.writeFileSync(configPath, JSON.stringify({ models: { providers: { github: { baseUrl: "https://example.test/v1", apiKey: "test-only-key", models: [{ id: "test" }] } } } }));
    vi.stubEnv("OPENCLAW_CONFIG_PATH", configPath);
    mocks.status.mockResolvedValue({ claude: { subscription: false }, codex: { subscription: false } });
    setSubscriptionSettings({ localFallbackEnabled: true, apiFallbackEnabled: true, apiFallbackModel: "github/test" });
    const fetchMock = vi.fn(async (url: string) => url.includes("11434") ? { ok: false, status: 503 } :
      { ok: true, json: async () => ({ choices: [{ message: { content: "응답" }, finish_reason: "stop" }] }) });
    vi.stubGlobal("fetch", fetchMock);
    const result = await runSubscriptionAgent({ agentId: "review", task: "확인" });
    expect(result.engine).toBe("github-api-fallback");
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(["http://127.0.0.1:11434/api/tags", "https://example.test/v1/chat/completions"]);
    fetchMock.mockClear();
    await expect(runSubscriptionAgent({ agentId: "review", task: "확인", signal: AbortSignal.abort() })).rejects.toThrow(/중단/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("API는 동의한 등록 모델만 호출하고 도구 없이 출력 상한을 적용한다", async () => {
    const configPath = path.join(temp, "openclaw.json");
    fs.writeFileSync(configPath, JSON.stringify({ models: { providers: { nvidia: { baseUrl: "https://example.test/v1", apiKey: "test-only-key", models: [{ id: "test-model" }] } } } }));
    vi.stubEnv("OPENCLAW_CONFIG_PATH", configPath);
    mocks.status.mockResolvedValue({ claude: { subscription: false }, codex: { subscription: false } });
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ model: "test-model", choices: [{ message: { content: "완료" }, finish_reason: "stop" }] }) }));
    vi.stubGlobal("fetch", fetchMock);
    setSubscriptionSettings({ apiFallbackModel: "nvidia/test-model" });
    await expect(runSubscriptionAgent({ agentId: "review", task: "확인" })).rejects.toThrow("[AI_PAUSED]");
    expect(fetchMock).not.toHaveBeenCalled();
    setSubscriptionSettings({ apiFallbackEnabled: true });
    const result = await runSubscriptionAgent({ agentId: "review", task: "확인" });
    expect(result.engine).toBe("nvidia-api-fallback");
    const body = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
    expect(body.max_tokens).toBe(2048);
    expect(body.tools).toBeUndefined();
    expect(getRunHistory()[0]).toMatchObject({ provider: "nvidia", permission: "text-only", status: "completed" });
    saveAllocation({ ...getAllocation(), assignments: { review: { provider: "codex", model: "", locked: true, allowFallback: false } } }, 0);
    fetchMock.mockClear();
    await expect(runSubscriptionAgent({ agentId: "review", task: "확인" })).rejects.toThrow("[AI_PAUSED]");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
