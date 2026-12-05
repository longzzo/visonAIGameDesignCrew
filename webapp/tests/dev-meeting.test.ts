import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mcp = vi.hoisted(() => ({ tools: [] as any[], call: vi.fn() }));
vi.mock("../server/mcp-hub.mjs", () => ({
  ensureCurrentProject: vi.fn(), toolsForAgent: () => mcp.tools, allTools: () => [],
  callTool: mcp.call,
}));
vi.mock("../server/mcp-execution.mjs", () => ({ acquireMcpExecution: async () => ({ tools: mcp.tools, call: mcp.call, release() {} }) }));
vi.mock("../server/subscription-agents.mjs", () => ({
  getSubscriptionStatus: async () => ({ claude: { subscription: false }, codex: { subscription: false } }),
  runClaudeSubscription: vi.fn(), withSubscriptionSlot: (fn: any) => fn(), subscriptionEnvironment: () => ({}),
}));
import { runDevTask, runDevMeeting } from "../server/dev-provider.mjs";

describe("실제 개발 실행 경로의 미완료 차단 (모델 응답 모의)", () => {
  let temp: string;
  const fetchMock = vi.fn();
  const response = (content: string, finish_reason = "stop", tool_calls?: unknown[]) => ({
    ok: true, json: async () => ({ choices: [{ message: { content, tool_calls }, finish_reason }] }),
  });
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-dev-meeting-"));
    const config = path.join(temp, "config.json");
    fs.writeFileSync(config, JSON.stringify({ models: { providers: { mock: { baseUrl: "https://model.test", apiKey: "mock-key" } } }, agents: { defaults: { model: { primary: "mock/model" } } } }));
    vi.stubEnv("OPENCLAW_CONFIG_PATH", config);
    vi.stubEnv("VE_DATA_ROOT", temp);
    fetchMock.mockReset();
    mcp.tools = []; mcp.call.mockReset(); mcp.call.mockResolvedValue({ text: "도구 결과", isError: false });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(temp, { recursive: true, force: true }); });

  it.each([["", "stop"], ["응답이 잘림", "length"], ["응답", "content_filter"]])("빈 응답·잘린 응답은 성공이 아니다 (%s/%s)", async (text, reason) => {
    fetchMock.mockResolvedValue(response(text, reason));
    expect((await runDevTask({ agentId: "testeng", task: "검토" })).ok).toBe(false);
  });
  it("최대 도구 단계에 도달하면 미완료로 반환한다", async () => {
    fetchMock.mockResolvedValue(response("계속 작업", "tool_calls", [{ id: "1", function: { name: "mock__read_file", arguments: "{}" } }]));
    expect((await runDevTask({ agentId: "testeng", task: "검토", maxSteps: 1 })).ok).toBe(false);
  });
  it.each([
    ["other__write_file", "{}", false],
    ["mock__read_file", "{broken", false],
    ["mock__read_file", "null", false],
    ["mock__read_file", "[]", false],
    ["mock__read_file", '{"path":"sample.txt"}', true],
  ])("배정 도구와 JSON 객체를 검사한 뒤 호출한다 (%s/%s)", async (name, args, allowed) => {
    mcp.tools = [{ server: "mock", name: "read_file", inputSchema: { type: "object" } }];
    fetchMock.mockResolvedValue(response("도구 요청", "tool_calls", [{ id: "1", function: { name, arguments: args } }]));
    await runDevTask({ agentId: "testeng", task: "검토", maxSteps: 1 });
    expect(mcp.call).toHaveBeenCalledTimes(allowed ? 1 : 0);
    if (allowed) expect(mcp.call).toHaveBeenCalledWith("mock", "read_file", { path: "sample.txt" });
  });
  it("자동 배정된 복합 회의는 직접 호출해도 모델 실행 전에 목표 초안으로 안내한다", async () => {
    const onStep = vi.fn();
    await expect(runDevMeeting({ leadId: "gameplay", task: "이동 코드 수정", onStep })).rejects.toThrow(/구현 목표 초안 열기/);
    expect(onStep).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("알 수 없는 엔진 이름으로는 구현·검토를 시작하지 않는다", async () => {
    const onStep = vi.fn();
    await expect(runDevMeeting({ leadId: "gameplay", task: "구현", engine: "unknown" as any, onStep })).rejects.toThrow(/실행 엔진/);
    expect(onStep).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("요청 시간 초과가 발생하면 완료 이벤트를 만들지 않는다", async () => {
    fetchMock.mockRejectedValue(new DOMException("제공자 응답 시간 초과", "TimeoutError"));
    const steps: any[] = [];
    await expect(runDevMeeting({ leadId: "gameplay", task: "구현", engine: "provider", onStep: step => steps.push(step) })).rejects.toThrow(/시간 초과/);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(steps.some(step => step.kind === "done")).toBe(false);
  });
  it("구현 응답이 비었으면 후속 모델 호출 없이 중지한다", async () => {
    fetchMock.mockResolvedValue(response(""));
    const steps: any[] = [];
    const out = await runDevMeeting({ leadId: "gameplay", task: "구현", engine: "provider", onStep: step => steps.push(step) });
    expect(out.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(steps.filter(step => step.kind === "done")).toHaveLength(1);
    expect(steps.at(-1)).toMatchObject({ ok: false, verification: "not_run", responseStatus: "incomplete" });
  });
  it.each(["판정: ✅ 통과", "충분히 긴 검토 의견이지만 최종 판정이나 실행한 테스트가 없습니다."])("AI 통과 주장과 판정 누락 모두 실제 검증 완료로 처리하지 않는다", async text => {
    fetchMock.mockResolvedValueOnce(response("구현 보고")).mockResolvedValueOnce(response("리뷰 의견")).mockResolvedValueOnce(response(text));
    const steps: any[] = [];
    const out = await runDevMeeting({ leadId: "gameplay", task: "구현", engine: "provider", onStep: step => steps.push(step) });
    expect(out.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(steps.at(-1)).toMatchObject({ ok: false, responseStatus: "complete", verification: "not_run" });
  });
});
